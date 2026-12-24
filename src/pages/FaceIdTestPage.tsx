// Temporary: checks on a real phone what the app lock will rely on. Uses made-up data only.
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, Copy, Minus, ScanFace, X } from "lucide-react";
import { askPasskey, createPasskey, type Approval } from "../lib/passkey.js";
import { keyFromSecret, open, randomBytes, seal, toB64, type Bytes } from "../lib/vault-crypto.js";
import { Button, cx } from "../components/ui.js";

type CheckId = "create" | "secret" | "unlock" | "signature" | "restart" | "offline" | "auto" | "return";
const CHECKS: { id: CheckId; label: string; how: string }[] = [
  { id: "create", label: "Face ID can be set up", how: "Tap Set up Face ID" },
  { id: "secret", label: "It can encrypt data", how: "Same tap" },
  { id: "unlock", label: "It opens the encrypted data", how: "Tap Unlock with Face ID" },
  { id: "signature", label: "The same Face ID can sign you in", how: "Same tap" },
  { id: "restart", label: "Works after closing the app", how: "Swipe the app away, open it, come back here" },
  { id: "offline", label: "Works in airplane mode", how: "Turn airplane mode on, close and reopen the app, come back here" },
  { id: "auto", label: "Asks by itself when opened", how: "Happens when you reopen this page. Good to have, not required" },
  { id: "return", label: "Asks again after being away", how: "Leave the app for 10 seconds, come back. Good to have, not required" },
];
const OPTIONAL: CheckId[] = ["auto", "return"];
type Result = { ok: boolean; note: string };
type Saved = {
  id: Bytes;
  salt: Bytes;
  publicKey: Bytes | null;
  algorithm: number;
  provider: string;
  sealed: Bytes | null;
  fingerprint: string;
  madeIn: string;
  results: Partial<Record<CheckId, Result>>;
};
const PROVIDERS: Record<string, string> = {
  fbfc3007154e4ecc8c0b6e020557d7bd: "Apple Passwords",
  bada5566a7aa401fbd9645619a55120d: "1Password",
  ea9b8d664d011d213ce4b6b48cb575d4: "Google Password Manager",
};
// A new value each time the app starts, to tell a restart from a revisit
const RUN = toB64(randomBytes(8));
const LABEL = "travelplan:faceid-test";
const AWAY_MS = 8_000;

// ---- storage (separate from the app's own) ----
const DB = "travelplan-faceid-test";
async function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction("kv", mode);
      const r = run(t.objectStore("kv"));
      t.oncomplete = () => resolve(r.result);
      t.onabort = t.onerror = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}
const read = () => store<Saved | undefined>("readonly", (s) => s.get("test"));
const write = (v: Saved) => store("readwrite", (s) => s.put(v, "test"));

const digest = async (b: Bytes) => toB64(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
const why = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 160) : "Unknown error");

/** What the server will do when Face ID is used to sign in. */
async function signatureHolds(t: Saved, a: Approval, challenge: Bytes): Promise<Result> {
  if (!t.publicKey) return { ok: false, note: "No public key from this browser" };
  const client = JSON.parse(new TextDecoder().decode(a.clientData)) as { challenge: string; origin: string; type: string };
  const expected = toB64(challenge).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  if (client.type !== "webauthn.get" || client.challenge !== expected || client.origin !== location.origin) return { ok: false, note: "Signed something else" };
  if (!(a.authenticatorData[32] & 4)) return { ok: false, note: "Signed without checking your face" };
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", a.clientData));
  const signed = new Uint8Array(a.authenticatorData.length + 32);
  signed.set(a.authenticatorData);
  signed.set(hash, a.authenticatorData.length);
  const ec = t.algorithm === -7;
  const key = await crypto.subtle.importKey("spki", t.publicKey, ec ? { name: "ECDSA", namedCurve: "P-256" } : { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify(ec ? { name: "ECDSA", hash: "SHA-256" } : "RSASSA-PKCS1-v1_5", key, ec ? derToRaw(a.signature) : a.signature, signed);
  return { ok, note: ok ? "Signature is valid" : "Signature doesn't match" };
}

/** Passkeys sign in DER; Web Crypto wants the two 32-byte halves. */
function derToRaw(der: Bytes): Bytes {
  const out = new Uint8Array(64);
  let at = 2;
  for (const end of [32, 64]) {
    const len = der[at + 1];
    const n = der.subarray(at + 2, at + 2 + len);
    const trimmed = n.length > 32 ? n.subarray(n.length - 32) : n;
    out.set(trimmed, end - trimmed.length);
    at += 2 + len;
  }
  return out;
}

let asking = false; // one Face ID prompt at a time

export default function FaceIdTestPage({ onBack }: { onBack: () => void }) {
  const [test, setTest] = useState<Saved | null>(null);
  const [status, setStatus] = useState("Checking…");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const started = useRef(false);

  const save = async (t: Saved) => {
    await write(t);
    setTest({ ...t });
  };

  const setUp = async () => {
    if (asking) return;
    asking = true;
    setBusy(true);
    const salt = randomBytes(32);
    const t: Saved = { id: randomBytes(0), salt, publicKey: null, algorithm: 0, provider: "", sealed: null, fingerprint: "", madeIn: RUN, results: {} };
    try {
      const made = await createPasskey({ user: { id: randomBytes(16), name: "Travel Plan test" }, salt, challenge: randomBytes(32) });
      Object.assign(t, { id: made.id, publicKey: made.publicKey, algorithm: made.algorithm, provider: made.provider });
      t.results.create = { ok: true, note: PROVIDERS[made.provider] ?? `Kept by ${made.provider || "unknown"}` };
      let secret = made.secret;
      let note = "One approval";
      if (!secret && made.supportsSecret) {
        secret = (await askPasskey({ ids: [made.id], salt, challenge: randomBytes(32) })).secret;
        note = "Needed a second approval";
      }
      if (secret) {
        // As big as a photo, so this also shows the phone keeps real files
        const data = new Uint8Array(3_000_000).map((_, i) => (i * 31) & 255);
        t.fingerprint = await digest(data);
        t.sealed = await seal(await keyFromSecret(secret, LABEL), data, LABEL);
        t.results.secret = { ok: true, note };
      } else t.results.secret = { ok: false, note: "This passkey app doesn't support it" };
      const kept = await navigator.storage?.persist?.().catch(() => false);
      setStatus(`Set up. ${kept ? "The phone promised to keep the data." : "The phone made no promise to keep the data."}`);
    } catch (e) {
      const failed: CheckId = t.results.create ? "secret" : "create";
      t.results[failed] = { ok: false, note: why(e) };
      setStatus("That didn't work. The reason is in the list.");
    } finally {
      await save(t).catch((e) => setStatus(why(e)));
      asking = false;
      setBusy(false);
    }
  };

  const unlock = useCallback(async (how: "tap" | "auto" | "return") => {
    if (asking) return;
    asking = true;
    setBusy(true);
    try {
      const t = await read();
      if (!t?.sealed) return;
      try {
        const challenge = randomBytes(32);
        const a = await askPasskey({ ids: [t.id], salt: t.salt, challenge });
        if (!a.secret) throw new Error("Face ID passed but gave no secret");
        const data = await open(await keyFromSecret(a.secret, LABEL), t.sealed, LABEL);
        const same = (await digest(data)) === t.fingerprint;
        // navigator.onLine can be wrong, so ask the network
        const offline = await fetch("/api/health", { cache: "no-store" }).then(() => false, () => true);
        t.results.unlock = { ok: same, note: same ? "Opened, nothing changed" : "The data came back different" };
        t.results.signature = await signatureHolds(t, a, challenge).catch((e) => ({ ok: false, note: why(e) }));
        if (same && t.madeIn !== RUN) t.results.restart = { ok: true, note: "Opened after a restart" };
        if (same && offline) t.results.offline = { ok: true, note: t.madeIn !== RUN ? "Opened with no connection, after a restart" : "Opened with no connection" };
        if (how !== "tap") t.results[how] = { ok: true, note: "No tap needed" };
        setStatus(`Unlocked${offline ? " with no connection" : ""}.`);
      } catch (e) {
        if (how === "tap") t.results.unlock = { ok: false, note: why(e) };
        else if (!t.results[how]?.ok) t.results[how] = { ok: false, note: why(e) };
        setStatus(how === "tap" ? "That didn't work. The reason is in the list." : "It didn't ask by itself. Tap Unlock.");
      }
      await save(t);
    } catch (e) {
      setStatus(why(e));
    } finally {
      asking = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    read().then(
      (t) => {
        if (t) setTest(t);
        setStatus(t?.sealed ? "Ready." : "Not set up yet.");
        if (t?.sealed && t.madeIn !== RUN) void unlock("auto");
      },
      (e) => setStatus(why(e)),
    );
  }, [unlock]);

  useEffect(() => {
    let left = 0;
    const on = () => {
      if (document.visibilityState === "hidden") left = Date.now();
      else if (left && Date.now() - left > AWAY_MS) void unlock("return");
    };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [unlock]);

  const report = () => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches;
    return [
      `Face ID test, ${standalone ? "home-screen app" : "browser tab"}`,
      navigator.userAgent,
      ...CHECKS.map((c) => {
        const r = test?.results[c.id];
        return `${r ? (r.ok ? "PASS" : "FAIL") : "not run"}  ${c.label}${r ? ` (${r.note})` : ""}`;
      }),
    ].join("\n");
  };

  const remove = async () => {
    await store("readwrite", (s) => s.clear());
    setTest(null);
    setStatus("Test data deleted. Remove the “Travel Plan test” passkey in your Passwords app too.");
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <div className="flex items-center gap-1">
        <button onClick={onBack} className="-ml-2 rounded-full p-2 hover:bg-card" aria-label="Back to settings">
          <ChevronLeft size={22} />
        </button>
        <h2 className="squiggle font-display text-2xl font-semibold">Face ID test</h2>
      </div>
      <p className="text-ink-soft">Uses made-up data, nothing from your trip. If your phone asks where to save the passkey, choose Apple Passwords.</p>
      <Button onClick={() => (test?.sealed ? unlock("tap") : setUp())} disabled={busy}>
        <ScanFace size={19} /> {test?.sealed ? "Unlock with Face ID" : "Set up Face ID"}
      </Button>
      <p role="status" className="text-sm font-semibold">
        {status}
      </p>
      <ul className="flex flex-col rounded-3xl border border-line bg-paper px-4 shadow-soft">
        {CHECKS.map((c) => {
          const r = test?.results[c.id];
          return (
            <li key={c.id} className="flex items-start gap-3 border-b border-line py-3 last:border-0">
              <span
                className={cx(
                  "mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full",
                  !r ? "bg-cream text-ink-faint" : r.ok ? "bg-ok-soft text-ok" : OPTIONAL.includes(c.id) ? "bg-warn-soft text-warn" : "bg-danger-soft text-danger",
                )}
              >
                {!r ? <Minus size={14} /> : r.ok ? <Check size={14} /> : <X size={14} />}
              </span>
              <span className="min-w-0">
                <span className="block font-semibold">{c.label}</span>
                <span className="block break-words text-sm text-ink-soft">{r ? r.note : c.how}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="soft" size="sm" onClick={() => navigator.clipboard.writeText(report()).then(() => setCopied(true), () => setStatus("Couldn't copy. A screenshot works too."))}>
          <Copy size={16} /> {copied ? "Copied" : "Copy results"}
        </Button>
        {test && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void remove()}>
            Delete test data
          </Button>
        )}
      </div>
    </div>
  );
}
