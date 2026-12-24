import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ChevronLeft, CloudDownload, Lock, Plus, ScanFace, Settings2, Smartphone } from "lucide-react";
import { MAX_FILE_BYTES, type DocMember } from "../../shared/documents.js";
import { useBootstrap } from "../lib/api.js";
import { toJpeg } from "../lib/images.js";
import { useOnline } from "../lib/network.js";
import { matchNumber } from "../lib/crypto.js";
import { wasCancelled } from "../lib/passkey.js";
import { providerName } from "../lib/providers.js";
import { skipFaceId, useSession } from "../lib/session.js";
import {
  addDocument,
  approveAccess,
  askForAccess,
  createVault,
  editDocument,
  lock,
  removeAccess,
  resetVault,
  stayOpen,
  syncDocuments,
  unlock,
  useVault,
  type Doc,
  type DocKind,
  type DocMeta,
} from "../lib/vault.js";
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
      // Cancelling Face ID isn't an error worth shouting about.
      if (!wasCancelled(err)) setError(message(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

const ErrorText = ({ children }: { children: ReactNode }) => (children ? <p role="alert" className="text-sm font-semibold text-danger">{children}</p> : null);

function Panel({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 rounded-[28px] border border-line bg-paper p-6 shadow-soft">
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-coral-soft text-coral">{icon}</span>
      <h3 className="font-display text-xl font-semibold">{title}</h3>
      {children}
    </div>
  );
}

const FaceIdButton = ({ busy, onClick, needsNet, children }: { busy: boolean; onClick: () => void; needsNet?: boolean; children: ReactNode }) => (
  <Button needsNet={needsNet} disabled={busy} onClick={onClick}>
    <ScanFace size={19} /> {children}
  </Button>
);

function NeedsFaceId() {
  return (
    <Panel icon={<ScanFace size={22} />} title="Documents need Face ID">
      <p className="text-[15px] text-ink-soft">Only your face or fingerprint opens them, so set that up on this device first.</p>
      <Button onClick={() => skipFaceId(false)}>
        <ScanFace size={19} /> Set up Face ID
      </Button>
    </Panel>
  );
}

function Setup() {
  const { busy, error, run } = useAction();
  return (
    <Panel icon={<Lock size={22} />} title="Keep your documents here">
      <p className="text-[15px] text-ink-soft">
        They're encrypted on your phone before they're uploaded, and only your Face ID opens them. Your travel partner asks for access from their own account and you approve it.
      </p>
      <ErrorText>{error}</ErrorText>
      <FaceIdButton needsNet busy={busy} onClick={() => run(createVault)}>
        Start
      </FaceIdButton>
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
        Nobody can open them any more?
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
      <p className="text-sm">If anyone else can still open Documents, ask them for access instead. Otherwise you can delete them all and add them again.</p>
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

function MatchNumber({ vaultId, passkeyId, publicKey }: { vaultId: string; passkeyId: string; publicKey: string }) {
  const [number, setNumber] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    setNumber(null);
    void matchNumber(vaultId, passkeyId, publicKey).then((n) => !gone && setNumber(n));
    return () => {
      gone = true;
    };
  }, [vaultId, passkeyId, publicKey]);
  return (
    <div data-testid="match-number" className="rounded-2xl border border-line bg-card px-4 py-3 text-center font-display text-2xl font-semibold tabular-nums tracking-wide">
      {number ?? "…"}
    </div>
  );
}

function NoAccess() {
  const { vault, mine, members, askedWith } = useVault();
  const { data: boot } = useBootstrap();
  const { busy, error, run } = useAction();
  const names = [...new Set(members.filter((m) => m.approved).map((m) => (m.userId === boot?.me.id ? "you, on your other device" : (boot?.users.find((u) => u.id === m.userId)?.name ?? "someone"))))];
  const who = names.join(" or ");
  if (mine && askedWith)
    return (
      <Panel icon={<Lock size={22} />} title="Waiting for approval">
        <p className="text-[15px] text-ink-soft">
          {who ? `Ask ${who} to open Documents.` : "Someone with access has to open Documents."} Their screen must show this same number before they approve:
        </p>
        <MatchNumber vaultId={vault!.id} passkeyId={mine.passkeyId} publicKey={askedWith} />
        <p className="text-sm text-ink-soft">This page opens by itself once they do.</p>
        <StartOver />
      </Panel>
    );
  return (
    <Panel icon={<Lock size={22} />} title={names.length ? "Ask for access" : "Nobody can open these"}>
      {names.length > 0 ? (
        <>
          <p className="text-[15px] text-ink-soft">Documents are already set up. Ask with your Face ID, then {who} can approve it.</p>
          <ErrorText>{error}</ErrorText>
          <FaceIdButton needsNet busy={busy} onClick={() => run(askForAccess)}>
            Ask for access
          </FaceIdButton>
        </>
      ) : (
        <p className="text-[15px] text-ink-soft">No Face ID has access any more, so the documents saved here can't be recovered.</p>
      )}
      <StartOver />
    </Panel>
  );
}

function Unlock() {
  const { busy, error, run } = useAction();
  return (
    <Panel icon={<Lock size={22} />} title="Documents are locked">
      <ErrorText>{error}</ErrorText>
      <FaceIdButton busy={busy} onClick={() => run(unlock)}>
        Open with Face ID or fingerprint
      </FaceIdButton>
      <StartOver />
    </Panel>
  );
}

function Request({ member }: { member: DocMember }) {
  const { data: boot } = useBootstrap();
  const { vault } = useVault();
  const { busy, error, run } = useAction();
  const mine = member.userId === boot?.me.id;
  const name = mine ? "You, on another device," : (boot?.users.find((u) => u.id === member.userId)?.name ?? "Someone");
  return (
    <div role="group" aria-label="Access request" className="flex flex-col gap-3 rounded-3xl border border-coral bg-paper p-5 shadow-soft">
      <div className="font-display text-lg font-semibold">{name} asked for access</div>
      <p className="text-[15px] text-ink-soft">Look at {mine ? "your other device" : "their phone"}. Approve only if it shows exactly this number:</p>
      <MatchNumber vaultId={vault!.id} passkeyId={member.passkeyId} publicKey={member.publicKey} />
      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap gap-2">
        <FaceIdButton needsNet busy={busy} onClick={() => run(() => approveAccess(member))}>
          It matches, approve
        </FaceIdButton>
        <Button needsNet variant="ghost" disabled={busy} onClick={() => run(() => removeAccess(member))}>
          Turn down
        </Button>
      </div>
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

function Manage() {
  const { members, mine } = useVault();
  const { data: boot } = useBootstrap();
  const { busy, error, run } = useAction();
  const approved = members.filter((m) => m.approved);
  return (
    <div className="flex flex-col gap-4 pt-2">
      <div className="text-xs font-bold uppercase tracking-wide text-ink-soft">Who can open these</div>
      {approved.map((m) => {
        const user = boot?.users.find((u) => u.id === m.userId);
        const here = m.passkeyId === mine?.passkeyId;
        return (
          <div key={m.passkeyId} className="flex items-center gap-3 rounded-3xl border border-line bg-card/70 p-4">
            {user && <Avatar name={user.name} color={user.color} size={32} />}
            <div className="min-w-0 flex-1">
              <div className="font-display font-semibold">{user?.name ?? "Someone"}</div>
              <p className="text-sm text-ink-soft">{here ? "This device" : providerName(m.provider)}</p>
            </div>
            {!here && (
              <Button
                needsNet
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => confirm(`Take away ${user?.name ?? "this device"}'s access to Documents?`) && void run(() => removeAccess(m))}
              >
                Remove
              </Button>
            )}
          </div>
        );
      })}
      <ErrorText>{error}</ErrorText>
      {approved.length === 1 && (
        <p className="rounded-2xl bg-warn-soft px-4 py-3 text-sm font-semibold">
          Only your Face ID opens these. If you lose it, the documents are gone, so give your travel partner access too.
        </p>
      )}
      <p className="text-sm text-ink-soft">
        Documents lock a minute after you leave this page, after 5 minutes without a touch, and whenever the app locks. Signing out removes them from this device.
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
  const { loaded, synced, vault, mine, members, docs, unlocked } = useVault();
  const { protected: faceId } = useSession();
  const online = useOnline();
  const [openId, setOpenId] = useState<string | null>(null);
  const [form, setForm] = useState<Doc | "new" | null>(null);
  const [managing, setManaging] = useState(false);

  // Requests and approvals come from another phone, so keep looking while this is open.
  const waiting = Boolean(vault && !mine?.vaultKey);
  useEffect(() => {
    if (!online) return;
    void syncDocuments();
    const t = setInterval(() => document.visibilityState === "visible" && void syncDocuments(), waiting ? 4000 : 15_000);
    return () => clearInterval(t);
  }, [online, waiting]);
  useEffect(() => stayOpen(), []);
  // Locking closes whatever was on screen.
  useEffect(() => {
    if (unlocked) return;
    setOpenId(null);
    setForm(null);
    setManaging(false);
  }, [unlocked]);

  const order = (d: Doc) => KINDS.findIndex((k) => k.id === kindOf(d.info?.kind).id);
  const sorted = [...docs].sort((a, b) => order(a) - order(b) || (a.info?.title ?? "").localeCompare(b.info?.title ?? ""));
  const opened = docs.find((d) => d.id === openId && d.info);

  let content: ReactNode;
  if (!faceId) content = <NeedsFaceId />;
  else if (!loaded || (!vault && !synced && online)) content = <div className="py-16 text-center text-4xl bob">🧭</div>;
  else if (!vault)
    content = synced ? (
      <Setup />
    ) : (
      <Empty emoji="📡" title="Connect once first">
        Your documents aren't on this device yet. Open this page with a connection and they'll be here offline after that.
      </Empty>
    );
  else if (!mine?.vaultKey) content = <NoAccess />;
  else if (!unlocked) content = <Unlock />;
  else
    content = (
      <>
        {members.filter((m) => !m.approved).map((m) => (
          <Request key={m.passkeyId} member={m} />
        ))}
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
        <Manage />
      </Sheet>
    </div>
  );
}
