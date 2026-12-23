import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ChevronLeft, CloudDownload, Copy, Lock, Plus, ScanFace, Settings2, Smartphone } from "lucide-react";
import { MAX_FILE_BYTES } from "../../shared/documents.js";
import { useBootstrap } from "../lib/api.js";
import { toJpeg } from "../lib/images.js";
import { useOnline } from "../lib/network.js";
import {
  addDocument,
  addPasskey,
  changePassphrase,
  createVault,
  editDocument,
  lock,
  passkeySupported,
  removePasskey,
  resetVault,
  syncDocuments,
  unlock,
  unlockWithPasskey,
  useVault,
  type Doc,
  type DocKind,
  type DocMeta,
} from "../lib/vault.js";
import { passphraseProblem, suggestPassphrase } from "../lib/vault-crypto.js";
import { DocumentViewer } from "../components/DocumentViewer.js";
import { Avatar, Button, Empty, Field, Input, Select, Sheet, Textarea, cx } from "../components/ui.js";

const KINDS: { id: DocKind; label: string; emoji: string; tint: string }[] = [
  { id: "passport", label: "Passport or ID", emoji: "🛂", tint: "bg-flight" },
  { id: "insurance", label: "Insurance", emoji: "🩺", tint: "bg-activity" },
  { id: "visa", label: "Visa or entry permit", emoji: "📄", tint: "bg-hotel" },
  { id: "health", label: "Health and vaccines", emoji: "💉", tint: "bg-transport" },
  { id: "licence", label: "Driving licence", emoji: "🚗", tint: "bg-car" },
  { id: "other", label: "Other", emoji: "📎", tint: "bg-note" },
];
const kindOf = (id?: DocKind) => KINDS.find((k) => k.id === id) ?? KINDS[KINDS.length - 1];

// Formats every browser can show. Anything else a phone hands over (HEIC) is turned into a JPEG.
const SHOWN = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const ACCEPT = "image/*,.heic,.heif,application/pdf";

async function prepareFile(f: File): Promise<File> {
  if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) return new File([f], f.name, { type: "application/pdf" });
  if (SHOWN.includes(f.type)) return f;
  const jpeg = await toJpeg(f, 4000, 0.92);
  if (!jpeg) throw new Error("Photos and PDFs only");
  return jpeg;
}

const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong");

/** Runs one action at a time, keeping its error to show next to the button. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

const ErrorText = ({ children }: { children: ReactNode }) => (children ? <p role="alert" className="text-sm font-semibold text-danger">{children}</p> : null);

/** Lets a password manager file the passphrase under its own name, not as the app login. */
const VaultName = () => <input type="text" name="username" autoComplete="username" value="Travel documents" readOnly hidden />;

function Panel({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 rounded-[28px] border border-line bg-paper p-6 shadow-soft">
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-coral-soft text-coral">{icon}</span>
      <h3 className="font-display text-xl font-semibold">{title}</h3>
      {children}
    </div>
  );
}

/** Choosing a passphrase: a strong one is offered, or type your own. */
function PassphraseForm({ submit, action }: { submit: string; action: (passphrase: string) => Promise<void> }) {
  const [value, setValue] = useState(suggestPassphrase);
  const [kept, setKept] = useState(false);
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useAction();
  const id = useId();
  const problem = passphraseProblem(value);
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!problem && kept) void run(() => action(value));
  };
  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <VaultName />
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="text-xs font-bold uppercase tracking-wide text-ink-soft">
          Passphrase
        </label>
        <Input
          id={id}
          name="new-password"
          autoComplete="new-password"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setKept(false);
          }}
        />
        <div className="flex flex-wrap gap-x-4 text-sm font-semibold text-ink-soft">
          <button type="button" className="py-1.5 underline decoration-line hover:text-ink" onClick={() => setValue(suggestPassphrase())}>
            Suggest another
          </button>
          <button
            type="button"
            className="inline-flex items-center gap-1 py-1.5 underline decoration-line hover:text-ink"
            onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true), () => {})}
          >
            <Copy size={14} /> {copied ? "Copied" : "Copy"}
          </button>
        </div>
        {value && problem && <p className="text-sm text-ink-soft">{problem}</p>}
      </div>
      <label className="flex items-start gap-3 text-[15px]">
        <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-coral" checked={kept} onChange={(e) => setKept(e.target.checked)} />
        <span>I saved it in my password manager. If it's lost, nobody can recover these documents.</span>
      </label>
      <ErrorText>{error}</ErrorText>
      <Button needsNet type="submit" disabled={busy || !kept || Boolean(problem)}>
        {busy ? "Working…" : submit}
      </Button>
    </form>
  );
}

function Setup() {
  return (
    <Panel icon={<Lock size={22} />} title="Set a passphrase">
      <p className="text-[15px] text-ink-soft">
        Documents are encrypted on your phone before they're uploaded, with a passphrase only you and your travel partners know. It's separate from your login.
        Share it with them in person or through a password manager.
      </p>
      <PassphraseForm submit="Create" action={createVault} />
    </Panel>
  );
}

function StartOver() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const { busy, error, run } = useAction();
  if (!open)
    return (
      <button onClick={() => setOpen(true)} className="self-start py-1 text-sm font-semibold text-ink-soft underline decoration-line hover:text-ink">
        Lost the passphrase?
      </button>
    );
  return (
    <form
      className="flex flex-col gap-3 rounded-2xl border border-danger-line bg-danger-soft p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (confirm("Delete every document, for everyone, and start again?")) void run(() => resetVault(password));
      }}
    >
      <p className="text-sm">
        Ask your travel partner first. Without the passphrase the documents can't be opened; you can only delete them all and add them again.
      </p>
      <Field label="Your login password">
        <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button needsNet type="submit" variant="danger" disabled={busy || !password}>
        Delete all and start over
      </Button>
    </form>
  );
}

function Unlock({ passkey }: { passkey: boolean }) {
  const [value, setValue] = useState("");
  const { busy, error, run, setError } = useAction();
  return (
    <Panel icon={<Lock size={22} />} title="Documents are locked">
      {passkey && (
        <Button
          disabled={busy}
          onClick={() =>
            run(async () => {
              // Cancelling Face ID isn't an error worth shouting about.
              const ok = await unlockWithPasskey().catch(() => false);
              if (!ok) setError("That didn't work. Try again or use the passphrase.");
            })
          }
        >
          <ScanFace size={19} /> Unlock with Face ID or fingerprint
        </Button>
      )}
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            if (!(await unlock(value))) setError("Wrong passphrase");
          });
        }}
      >
        <VaultName />
        <Field label="Passphrase">
          <Input type="password" name="password" autoComplete="current-password" value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant={passkey ? "soft" : "primary"} disabled={busy || !value}>
          {busy ? "Unlocking…" : "Unlock"}
        </Button>
      </form>
      <StartOver />
    </Panel>
  );
}

function PasskeyOffer({ onDone }: { onDone?: () => void }) {
  const { passkey } = useVault();
  const [supported, setSupported] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => {
    void passkeySupported().then(setSupported);
  }, []);
  if (passkey || !supported) return null;
  return (
    <div className="flex flex-col gap-2 rounded-3xl border border-line bg-card/70 p-4 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <div className="font-display font-semibold">Skip the passphrase on this device</div>
        <p className="text-sm text-ink-soft">Unlock with Face ID or your fingerprint. It works offline too.</p>
        <ErrorText>{error}</ErrorText>
      </div>
      <Button size="sm" disabled={busy} onClick={() => run(async () => { await addPasskey(); onDone?.(); })}>
        <ScanFace size={17} /> Turn on
      </Button>
    </div>
  );
}

function DocumentForm({ doc, onClose }: { doc: Doc | "new"; onClose: () => void }) {
  const { data: boot } = useBootstrap();
  const editing = doc !== "new" ? doc : null;
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<DocMeta>(
    editing?.info ?? { title: "", kind: "passport", person: boot?.me.id ?? null, note: "", fileName: "", fileType: "" },
  );
  const [progress, setProgress] = useState<number | null>(null);
  const { busy, error, run } = useAction();
  const input = useRef<HTMLInputElement>(null);
  const users = boot?.users ?? [];
  const patch = (p: Partial<DocMeta>) => setInfo((i) => ({ ...i, ...p }));
  const owner = users.find((u) => u.id === info.person)?.name;
  const fallbackTitle = owner ? `${kindOf(info.kind).label}, ${owner}` : kindOf(info.kind).label;

  const pick = (f: File | undefined) =>
    f &&
    run(async () => {
      const ready = await prepareFile(f);
      if (ready.size > MAX_FILE_BYTES) throw new Error(`Files must be under ${MAX_FILE_BYTES / 1024 / 1024} MB`);
      setFile(ready);
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const details = { ...info, title: info.title.trim() || fallbackTitle, note: info.note.trim() };
    void run(async () => {
      if (editing) await editDocument(editing.id, details);
      else if (file) await addDocument(file, { ...details, fileName: file.name, fileType: file.type }, setProgress);
      onClose();
    }).finally(() => setProgress(null));
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 pt-2">
      {!editing && (
        <>
          <input
            ref={input}
            type="file"
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              void pick(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => input.current?.click()}
            className="flex items-center gap-3 rounded-2xl border-2 border-dashed border-line bg-card px-4 py-4 text-left"
          >
            <span className="text-2xl">{file ? (file.type === "application/pdf" ? "📄" : "🖼️") : "📷"}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-bold">{file ? file.name : "Choose a photo or PDF"}</span>
              <span className="block text-sm text-ink-soft">{file ? "Tap to pick another" : "Or take a picture, up to 20 MB"}</span>
            </span>
          </button>
        </>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Type">
          <Select value={info.kind} onChange={(e) => patch({ kind: e.target.value as DocKind })}>
            {KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Whose">
          <Select value={info.person ?? ""} onChange={(e) => patch({ person: e.target.value || null })}>
            <option value="">Everyone</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Name">
        <Input value={info.title} maxLength={120} placeholder={fallbackTitle} onChange={(e) => patch({ title: e.target.value })} />
      </Field>
      <Field label="Note" hint="Policy number, emergency phone, expiry date. Encrypted too.">
        <Textarea value={info.note} maxLength={2000} onChange={(e) => patch({ note: e.target.value })} />
      </Field>
      <ErrorText>{error}</ErrorText>
      <Button needsNet type="submit" disabled={busy || (!editing && !file)}>
        {progress !== null ? `Uploading ${Math.round(progress * 100)}%` : busy ? "Working…" : editing ? "Save" : "Encrypt and save"}
      </Button>
    </form>
  );
}

function Manage({ onClose }: { onClose: () => void }) {
  const { passkey } = useVault();
  const [changing, setChanging] = useState(false);
  return (
    <div className="flex flex-col gap-4 pt-2">
      <PasskeyOffer />
      {passkey && (
        <div className="flex items-center gap-3 rounded-3xl border border-line bg-card/70 p-4">
          <div className="min-w-0 flex-1">
            <div className="font-display font-semibold">Face ID or fingerprint</div>
            <p className="text-sm text-ink-soft">On for this device</p>
          </div>
          <Button size="sm" variant="ghost" onClick={() => void removePasskey()}>
            Turn off
          </Button>
        </div>
      )}
      {changing ? (
        <PassphraseForm
          submit="Change passphrase"
          action={async (p) => {
            await changePassphrase(p);
            onClose();
          }}
        />
      ) : (
        <Button variant="soft" onClick={() => setChanging(true)}>
          Change the passphrase
        </Button>
      )}
      <p className="text-sm text-ink-soft">
        Documents lock after 2 minutes in the background or 10 minutes without a touch. Signing out removes them from this device.
      </p>
    </div>
  );
}

function Row({ doc, onOpen }: { doc: Doc; onOpen: () => void }) {
  const { data: boot } = useBootstrap();
  const kind = kindOf(doc.info?.kind);
  const person = boot?.users.find((u) => u.id === doc.info?.person);
  return (
    <button
      onClick={onOpen}
      disabled={!doc.info}
      className="flex items-center gap-3 rounded-3xl border border-line bg-paper p-3.5 text-left shadow-soft transition hover:bg-card disabled:opacity-60"
    >
      <span className={cx("grid h-12 w-12 shrink-0 place-items-center rounded-2xl text-xl", kind.tint)}>{kind.emoji}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-bold">{doc.info?.title ?? "Couldn't decrypt"}</span>
        <span className="flex items-center gap-1 text-sm text-ink-soft">
          {doc.saved ? <Smartphone size={14} className="shrink-0" /> : <CloudDownload size={14} className="shrink-0" />}
          <span className="truncate">{doc.saved ? "Ready offline" : "Not on this device yet"}</span>
        </span>
      </span>
      {person && <Avatar name={person.name} color={person.color} size={28} />}
    </button>
  );
}

export function DocumentsPage({ onBack }: { onBack: () => void }) {
  const { loaded, synced, vault, docs, unlocked, passkey } = useVault();
  const online = useOnline();
  const [openId, setOpenId] = useState<string | null>(null);
  const [form, setForm] = useState<Doc | "new" | null>(null);
  const [managing, setManaging] = useState(false);

  useEffect(() => {
    if (online) void syncDocuments();
  }, [online]);
  // Locking closes whatever was on screen.
  useEffect(() => {
    if (unlocked) return;
    setOpenId(null);
    setForm(null);
    setManaging(false);
  }, [unlocked]);

  // iOS photographs the app for the app switcher; don't leave a passport in that picture.
  const [away, setAway] = useState(false);
  useEffect(() => {
    const on = () => setAway(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);

  const order = (d: Doc) => KINDS.findIndex((k) => k.id === kindOf(d.info?.kind).id);
  const sorted = [...docs].sort((a, b) => order(a) - order(b) || (a.info?.title ?? "").localeCompare(b.info?.title ?? ""));
  const opened = docs.find((d) => d.id === openId && d.info);

  let content: ReactNode;
  if (!loaded || (!vault && !synced && online)) content = <div className="py-16 text-center text-4xl bob">🧭</div>;
  else if (!vault)
    content = synced ? (
      <Setup />
    ) : (
      <Empty emoji="📡" title="Connect once first">
        Your documents aren't on this device yet. Open this page with a connection and they'll be here offline after that.
      </Empty>
    );
  else if (!unlocked) content = <Unlock passkey={passkey} />;
  else
    content = (
      <>
        <PasskeyOffer />
        {sorted.length ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {sorted.map((d) => (
              <Row key={d.id} doc={d} onOpen={() => setOpenId(d.id)} />
            ))}
          </div>
        ) : (
          <Empty emoji="🛂" title="Nothing here yet">
            Add passports, the health insurance, visas: photos or PDFs. They open without a connection.
          </Empty>
        )}
      </>
    );

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
      <div className="flex items-center gap-1">
        <button onClick={onBack} className="-ml-2 rounded-full p-2 hover:bg-card sm:hidden" aria-label="Back to calendar">
          <ChevronLeft size={22} />
        </button>
        <h2 className="squiggle font-display text-2xl font-semibold">Documents</h2>
        {unlocked && (
          <div className="ml-auto flex items-center">
            <Button variant="ghost" size="sm" onClick={lock} aria-label="Lock" title="Lock">
              <Lock size={18} />
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setManaging(true)} aria-label="Document settings" title="Document settings">
              <Settings2 size={18} />
            </Button>
            <Button needsNet size="sm" className="ml-1" onClick={() => setForm("new")}>
              <Plus size={16} /> Add
            </Button>
          </div>
        )}
      </div>
      {content}
      {unlocked && opened && <DocumentViewer doc={opened} onClose={() => setOpenId(null)} onEdit={() => { setOpenId(null); setForm(opened); }} />}
      <Sheet open={unlocked && form !== null} onClose={() => setForm(null)} title={form === "new" ? "Add a document" : "Edit details"}>
        {form && <DocumentForm doc={form} onClose={() => setForm(null)} />}
      </Sheet>
      <Sheet open={unlocked && managing} onClose={() => setManaging(false)} title="Document settings">
        <Manage onClose={() => setManaging(false)} />
      </Sheet>
      {away && unlocked && <div className="fixed inset-0 z-[70] bg-cream" />}
    </div>
  );
}
