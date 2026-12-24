// Documents on this device. Encrypted files are kept so they open with no signal; the key
// is in memory only while Documents is unlocked, which takes its own Face ID approval even
// when the app is already open. How the keys fit together: src/lib/crypto.ts.
import { useSyncExternalStore } from "react";
import { MAX_FILE_BYTES, PART_BYTES, PROOF_HEADER, partCount, type DocMember, type DocumentsResponse, type SealedDocument } from "../../shared/documents.js";
import { api, request } from "./api.js";
import {
  documentKey,
  fromB64,
  importPrivateKey,
  keyFromSecret,
  labels,
  newKeyPair,
  open,
  openJson,
  openSealedTo,
  openVault,
  randomBytes,
  seal,
  sealJson,
  sealTo,
  toB64,
  type Bytes,
  type OpenVault,
} from "./crypto.js";
import { openStore } from "./idb.js";
import { askPasskey, toB64url } from "./passkey.js";
import { currentPasskeyId, onErase, onLock, readLocal, writeLocal } from "./session.js";

export type DocKind = "passport" | "insurance" | "visa" | "health" | "licence" | "other";
export type DocMeta = { title: string; kind: DocKind; person: string | null; note: string; fileName: string; fileType: string };
export type Doc = SealedDocument & { info: DocMeta | null; saved: boolean };

export type VaultState = {
  /** This device's copy has been read */
  loaded: boolean;
  /** Heard from the server at least once since the app was unlocked */
  synced: boolean;
  vault: DocumentsResponse["vault"];
  mine: DocumentsResponse["mine"];
  members: DocMember[];
  docs: Doc[];
  /** The public key this device asked with, for the number both phones show */
  askedWith: string | null;
  unlocked: boolean;
  downloading: boolean;
};

const LOCK_LEFT_MS = 60_000;
const LOCK_IDLE_MS = 5 * 60_000;

const EMPTY: VaultState = { loaded: false, synced: false, vault: null, mine: null, members: [], docs: [], askedWith: null, unlocked: false, downloading: false };
let state = EMPTY;
type Mine = { publicKey: string; privateKey: CryptoKey };
let session: { vault: OpenVault; version: number; mine: Mine } | null = null;
// Goes up when the app locks or this device's copy is erased, so work under way stops there.
let epoch = 0;
// Goes up with each change made here, so an answer from before it isn't taken as the latest.
let changes = 0;
const listeners = new Set<() => void>();
const files = openStore("travelplan-documents", 2, ["files"] as const);

function set(patch: Partial<VaultState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
export const useVault = () =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );

const json = (method: string, body?: unknown): RequestInit => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const withProof = (init: RequestInit, proof: string): RequestInit => ({ ...init, headers: { ...init.headers, [PROOF_HEADER]: proof } });
const need = () => {
  if (!session) throw new Error("Documents are locked");
  return session;
};

// ---- Reading what's sealed ----

const keyOf = async (vault: OpenVault, d: SealedDocument) => documentKey(await open(vault.key, fromB64(d.key), labels.docKey(d.id)));

async function readInfo(d: SealedDocument): Promise<DocMeta | null> {
  if (!session) return null;
  const { vault } = session;
  return keyOf(vault, d)
    .then((key) => openJson<DocMeta>(key, d.meta, labels.meta(d.id)))
    .catch(() => null);
}
const withInfo = (list: SealedDocument[], saved: Set<string>): Promise<Doc[]> =>
  Promise.all(list.map(async (d) => ({ ...d, info: await readInfo(d), saved: saved.has(d.id) })));

// ---- This device's copy ----

const LIST = "documents";
const ASKED = "documents-asked";
type Asked = { vaultId: string; passkeyId: string; publicKey: string };

const sealedOnly = ({ info: _i, saved: _s, ...d }: Doc): SealedDocument => d;
const savedIds = async () => new Set(await files.keys("files").catch(() => []));
const saveList = () => writeLocal(LIST, { vault: state.vault, mine: state.mine, members: state.members, documents: state.docs.map(sealedOnly) } satisfies DocumentsResponse);
const markSaved = (id: string) => set({ docs: state.docs.map((d) => (d.id === id ? { ...d, saved: true } : d)) });

/** Kept only on a device locked with Face ID, like everything else. */
async function keepFile(id: string, bytes: Bytes): Promise<boolean> {
  if (!currentPasskeyId()) return false;
  const mine = epoch;
  const ok = await files.put("files", id, bytes).then(() => true, () => false);
  if (mine !== epoch) await files.del("files", id).catch(() => {});
  return ok && mine === epoch;
}

let loading: Promise<void> | null = null;
/** Read this device's copy. Needs no connection. */
export function loadDocuments() {
  return (loading ??= (async () => {
    const mine = epoch;
    const [local, asked, saved] = await Promise.all([readLocal<DocumentsResponse>(LIST), readLocal<Asked>(ASKED), savedIds()]);
    if (mine !== epoch) return;
    if (local) set({ vault: local.vault, mine: local.mine, members: local.members, docs: await withInfo(local.documents, saved), askedWith: askedWith(asked, local) });
    set({ loaded: true });
  })());
}
const askedWith = (asked: Asked | undefined, r: Pick<DocumentsResponse, "vault" | "mine">) =>
  asked && r.vault && r.mine && asked.vaultId === r.vault.id && asked.passkeyId === r.mine.passkeyId ? asked.publicKey : null;

async function download(d: SealedDocument): Promise<Bytes> {
  const out = new Uint8Array(d.size);
  let at = 0;
  for (let n = 0; n < d.parts; n++) {
    const bytes = new Uint8Array(await (await request(`/documents/${d.id}/parts/${n}`)).arrayBuffer());
    if (at + bytes.length > d.size) throw new Error("The document is damaged");
    out.set(bytes, at);
    at += bytes.length;
  }
  if (at !== d.size) throw new Error("The document is damaged");
  return out;
}

let syncing: Promise<void> | null = null;
let again = false;
/** Bring this device up to date: the list, then any file it doesn't have yet. */
export function syncDocuments(): Promise<void> {
  if (syncing) {
    again = true;
    return syncing;
  }
  return (syncing = (async () => {
    do {
      again = false;
      await doSync();
    } while (again);
  })().finally(() => (syncing = null)));
}

async function doSync() {
  await loadDocuments();
  const mine = epoch;
  const asOf = changes;
  const outdated = () => {
    if (changes !== asOf) again = true;
    return mine !== epoch || changes !== asOf;
  };
  let remote: DocumentsResponse;
  try {
    remote = await api<DocumentsResponse>("/documents");
  } catch {
    return; // offline: keep what's here
  }
  if (outdated()) return;
  const sameVault = state.vault?.id === remote.vault?.id;
  // Access was taken away, or someone started over.
  if (!remote.mine?.vaultKey || !sameVault) lock();
  // The key was replaced while Documents was open here.
  else if (session && remote.vault && session.version !== remote.vault.version) await reopen(remote).catch(() => lock());

  const keep = new Set(remote.documents.map((d) => d.id));
  const saved = await savedIds();
  const asked = await readLocal<Asked>(ASKED);
  const docs = await withInfo(remote.documents, saved);
  if (outdated()) return;
  set({ vault: remote.vault, mine: remote.mine, members: remote.members, docs, askedWith: askedWith(asked, remote), synced: true });
  for (const id of saved) if (!keep.has(id)) await files.del("files", id).catch(() => {});
  await saveList();

  const missing = currentPasskeyId() ? remote.documents.filter((d) => !saved.has(d.id)) : [];
  if (!missing.length || mine !== epoch) return;
  set({ downloading: true });
  try {
    for (const d of missing) {
      const bytes = await download(d);
      if (mine !== epoch) return;
      if (await keepFile(d.id, bytes)) markSaved(d.id);
    }
  } catch {
    /* the next sync picks up where this stopped */
  } finally {
    if (mine === epoch) set({ downloading: false });
  }
}

// ---- Locking ----

export function lock() {
  if (!session) return;
  session.vault.secret.fill(0);
  session = null;
  set({ unlocked: false, docs: state.docs.map((d) => ({ ...d, info: null })) });
}

onLock(() => {
  epoch++;
  lock();
  loading = null;
  set(EMPTY);
});
onErase(async () => {
  await files.clear("files");
});

let touched = 0;
let leaving: ReturnType<typeof setTimeout> | null = null;
/** Call while the Documents page is on screen; the result is for when it goes away. */
export function stayOpen() {
  if (leaving) clearTimeout(leaving);
  leaving = null;
  return () => {
    leaving = setTimeout(lock, LOCK_LEFT_MS);
  };
}
if (typeof window !== "undefined") {
  for (const e of ["pointerdown", "keydown", "wheel"]) window.addEventListener(e, () => (touched = Date.now()), { passive: true, capture: true });
  setInterval(() => session && Date.now() - touched > LOCK_IDLE_MS && lock(), 10_000);
}

// ---- This passkey's keys ----

/** Face ID, for Documents only: the approval that opened the app doesn't give this secret. */
async function askForKey(): Promise<{ passkeyId: string; key: CryptoKey }> {
  const passkeyId = currentPasskeyId();
  if (!passkeyId) throw new Error("Set up Face ID on this device first");
  // Nothing checks this signature. What proves it's you is that the secret opens the keys.
  const challenge = toB64url(randomBytes(32).buffer);
  const { secret } = await askPasskey({ ids: [passkeyId], purpose: "documents", challenge });
  return { passkeyId, key: await keyFromSecret(secret, "travelplan:v2:private") };
}

type SealedPair = { publicKey: string; privateKey: string };
async function newPair(passkeyId: string, key: CryptoKey) {
  const pair = await newKeyPair();
  const payload: SealedPair = { publicKey: pair.publicKey, privateKey: toB64(pair.privateKey) };
  const mine: Mine = { publicKey: pair.publicKey, privateKey: await importPrivateKey(pair.privateKey) };
  return { mine, sealed: { publicKey: pair.publicKey, privateKey: await sealJson(key, payload, labels.privateKey(passkeyId)) } };
}
async function openPair(passkeyId: string, key: CryptoKey, sealed: string): Promise<Mine> {
  const p = await openJson<SealedPair>(key, sealed, labels.privateKey(passkeyId));
  return { publicKey: p.publicKey, privateKey: await importPrivateKey(fromB64(p.privateKey)) };
}

/** The vault key as sealed to one member, and the certificate that says a member approved them. */
async function admit(vault: OpenVault, vaultId: string, version: number, m: { passkeyId: string; publicKey: string }) {
  return {
    vaultKey: await sealTo(m.publicKey, vault.secret, labels.member(vaultId, version, m.passkeyId)),
    cert: await sealJson(vault.key, m.publicKey, labels.cert(vaultId, version, m.passkeyId)),
  };
}

async function openWith(mine: Mine, r: Pick<DocumentsResponse, "vault" | "mine">) {
  const label = labels.member(r.vault!.id, r.vault!.version, r.mine!.passkeyId);
  return { vault: await openVault(await openSealedTo(mine, r.mine!.vaultKey!, label)), version: r.vault!.version, mine };
}
async function reopen(r: DocumentsResponse) {
  const next = await openWith(need().mine, r);
  if (session) session = next;
}

async function start(next: NonNullable<typeof session>) {
  session = next;
  touched = Date.now();
  set({ docs: await Promise.all(state.docs.map(async (d) => ({ ...d, info: await readInfo(d) }))) });
  if (session) set({ unlocked: true });
}

export async function unlock() {
  const { vault, mine } = state;
  if (!vault || !mine?.vaultKey) throw new Error("This device has no access yet");
  const at = epoch;
  const { passkeyId, key } = await askForKey();
  if (passkeyId !== mine.passkeyId) throw new Error("Connect once to update this device");
  const next = await openWith(await openPair(passkeyId, key, mine.privateKey), { vault, mine });
  if (at !== epoch) return;
  await start(next);
  void syncDocuments().then(replaceKeyIfNeeded).catch(() => {});
}

// ---- Setting up and sharing ----

export async function createVault() {
  const { passkeyId, key } = await askForKey();
  const { mine, sealed } = await newPair(passkeyId, key);
  const id = crypto.randomUUID();
  const vault = await openVault(randomBytes(32));
  const access = await admit(vault, id, 1, { passkeyId, publicKey: mine.publicKey });
  await api("/documents/vault", json("POST", { id, proof: vault.proof, ...sealed, ...access }));
  set({ vault: { id, version: 1, rotate: false }, mine: { passkeyId, ...sealed, vaultKey: access.vaultKey }, docs: [] });
  await saveList();
  await start({ vault, version: 1, mine });
  await syncDocuments();
}

export async function askForAccess() {
  const vaultId = state.vault!.id;
  const { passkeyId, key } = await askForKey();
  const { sealed } = await newPair(passkeyId, key);
  await api("/documents/access", json("POST", sealed));
  // The number is worked out from this copy, never from what the server says we sent.
  await writeLocal(ASKED, { vaultId, passkeyId, publicKey: sealed.publicKey } satisfies Asked);
  await syncDocuments();
}

/** Takes a fresh Face ID, so an unlocked phone someone grabbed can't let a stranger in. */
export async function approveAccess(m: DocMember) {
  const { vault, mine } = state;
  const { passkeyId, key } = await askForKey();
  const open = await openWith(await openPair(passkeyId, key, mine!.privateKey), { vault, mine });
  const access = await admit(open.vault, vault!.id, vault!.version, m);
  await api(
    `/documents/access/${m.passkeyId}/approve`,
    withProof(json("POST", { publicKey: m.publicKey, version: vault!.version, ...access }), open.vault.proof),
  ).finally(syncDocuments);
}

/** Turn a request down, or take access away; the key is replaced right after. */
export async function removeAccess(m: DocMember) {
  await api(`/documents/access/${m.passkeyId}`, withProof(json("DELETE"), need().vault.proof)).finally(syncDocuments);
  await replaceKeyIfNeeded();
}

/** After someone lost access: a new vault key, so the one they had opens nothing from now on. */
async function replaceKeyIfNeeded() {
  if (!session || !state.vault?.rotate) return;
  const { vault: old, version, mine } = session;
  const { id } = state.vault;
  if (version !== state.vault.version) return;
  const next = await openVault(randomBytes(32));
  const documents: Record<string, string> = {};
  for (const d of state.docs) documents[d.id] = toB64(await seal(next.key, await open(old.key, fromB64(d.key), labels.docKey(d.id)), labels.docKey(d.id)));
  const members: Record<string, { vaultKey: string; cert: string }> = {};
  for (const m of state.members.filter((x) => x.approved)) {
    const certified = await openJson<string>(old.key, m.cert ?? "", labels.cert(id, version, m.passkeyId)).catch(() => null);
    if (certified !== m.publicKey) throw new Error("One of the devices with access can't be verified");
    members[m.passkeyId] = await admit(next, id, version + 1, m);
  }
  try {
    await api("/documents/vault/rotate", withProof(json("POST", { version, proof: next.proof, documents, members }), old.proof));
    if (session) session = { vault: next, version: version + 1, mine };
  } finally {
    await syncDocuments();
  }
}

export async function resetVault(password: string) {
  await api("/documents/vault/reset", json("POST", { password }));
  lock();
  await syncDocuments();
}

// ---- Documents ----

export async function addDocument(file: File, info: DocMeta, onProgress: (done: number) => void) {
  if (file.size > MAX_FILE_BYTES) throw new Error(`Files must be under ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  if (!file.size) throw new Error("That file is empty");
  // If this key doesn't open what's already here, something is wrong: don't trust it with more.
  if (state.docs.some((d) => !d.info)) throw new Error("Some documents can't be opened, so nothing new can be added. Lock and unlock Documents, then try again.");
  const { vault } = need();
  const id = crypto.randomUUID();
  const raw = randomBytes(32);
  const own = await documentKey(raw);
  const sealed = await seal(own, new Uint8Array(await file.arrayBuffer()), labels.file(id));
  const meta = await sealJson(own, info, labels.meta(id));
  const key = toB64(await seal(vault.key, raw, labels.docKey(id)));
  // Documents may lock during a slow upload; everything sent from here on is already sealed.
  const { proof } = vault;
  const at = epoch;
  await api("/documents", withProof(json("POST", { id, key, meta, size: sealed.length }), proof));
  const parts = partCount(sealed.length);
  try {
    for (let n = 0; n < parts; n++) {
      const body = sealed.subarray(n * PART_BYTES, (n + 1) * PART_BYTES);
      await api(`/documents/${id}/parts/${n}`, withProof({ method: "PUT", body, headers: { "Content-Type": "application/octet-stream" } }, proof));
      onProgress((n + 1) / parts);
    }
    const done = await api<SealedDocument>(`/documents/${id}/ready`, withProof({ method: "POST" }, proof));
    if (at !== epoch) return;
    changes++;
    const saved = await keepFile(id, sealed);
    if (at !== epoch) return;
    const added = { ...done, info: await readInfo(done), saved };
    changes++;
    set({ docs: [...state.docs.filter((d) => d.id !== id), added] });
    await saveList();
  } catch (err) {
    await api(`/documents/${id}`, withProof(json("DELETE"), proof)).catch(() => {});
    throw err;
  }
}

export async function editDocument(id: string, info: DocMeta) {
  const { vault } = need();
  const doc = state.docs.find((d) => d.id === id)!;
  const meta = await sealJson(await keyOf(vault, doc), info, labels.meta(id));
  const d = await api<SealedDocument>(`/documents/${id}`, withProof(json("PATCH", { meta }), vault.proof));
  changes++;
  set({ docs: state.docs.map((x) => (x.id === id ? { ...x, ...d, info } : x)) });
  await saveList();
}

export async function deleteDocument(id: string) {
  await api(`/documents/${id}`, withProof(json("DELETE"), need().vault.proof));
  changes++;
  set({ docs: state.docs.filter((d) => d.id !== id) });
  await saveList();
  await files.del("files", id).catch(() => {});
}

/** The decrypted file, from this device when it's here. Only ever held in memory. */
export async function openDocument(d: Doc): Promise<Bytes> {
  const key = await keyOf(need().vault, d);
  const local = await files.get<Bytes>("files", d.id).catch(() => undefined);
  const sealed = local ?? (await download(d));
  if (!local) void keepFile(d.id, sealed).then((ok) => ok && markSaved(d.id));
  return open(key, sealed, labels.file(d.id));
}
