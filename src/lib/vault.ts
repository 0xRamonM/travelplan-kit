// Documents on this device: keeps an encrypted copy of every document in IndexedDB so they
// open with no signal, and holds the key in memory only while unlocked.
import { useSyncExternalStore } from "react";
import { MAX_FILE_BYTES, PART_BYTES, PROOF_HEADER, partCount, type DocumentsResponse, type SealedDocument, type VaultInfo } from "../../shared/documents.js";
import { api, ApiError } from "./api.js";
import { reportNetwork } from "./network.js";
import { fromB64, keyFromSecret, labels, lockKey, open, openJson, openVault, randomBytes, seal, sealJson, toB64, unlockKey, type Bytes, type OpenVault } from "./vault-crypto.js";

export type DocKind = "passport" | "insurance" | "visa" | "health" | "licence" | "other";
export type DocMeta = { title: string; kind: DocKind; person: string | null; note: string; fileName: string; fileType: string };
export type Doc = SealedDocument & { info: DocMeta | null; saved: boolean };

type Passkey = { vaultId: string; credentialId: Bytes; salt: Bytes; wrapped: Bytes };

export type VaultState = {
  /** The local copy has been read */
  loaded: boolean;
  /** Heard from the server at least once since the app opened */
  synced: boolean;
  vault: VaultInfo | null;
  docs: Doc[];
  unlocked: boolean;
  /** Face ID / fingerprint is set up on this device */
  passkey: boolean;
  downloading: boolean;
};

// Lock after this long in the background, or without a touch.
const LOCK_HIDDEN_MS = 2 * 60_000;
const LOCK_IDLE_MS = 10 * 60_000;

let state: VaultState = { loaded: false, synced: false, vault: null, docs: [], unlocked: false, passkey: false, downloading: false };
let session: OpenVault | null = null;
// Goes up when this device's copy is erased, so work already under way can't write it back.
let epoch = 0;
const listeners = new Set<() => void>();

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

// ---- IndexedDB (encrypted bytes only) ----

let dbPromise: Promise<IDBDatabase> | null = null;
function idb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("travelplan-documents", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("kv");
      req.result.createObjectStore("files");
    };
    req.onsuccess = () => {
      // iOS can drop the connection while the app sleeps; open a new one next time.
      req.result.onclose = () => (dbPromise = null);
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

async function tx<T>(store: "kv" | "files", mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const attempt = async () => {
    const t = (await idb()).transaction(store, mode);
    return new Promise<T>((resolve, reject) => {
      const req = run(t.objectStore(store));
      t.oncomplete = () => resolve(req.result);
      t.onabort = t.onerror = () => reject(t.error ?? req.error);
    });
  };
  try {
    return await attempt();
  } catch (err) {
    if (!(err instanceof DOMException && err.name === "InvalidStateError")) throw err;
    dbPromise = null;
    return attempt();
  }
}
const get = <T>(store: "kv" | "files", key: string) => tx<T | undefined>(store, "readonly", (s) => s.get(key));
const put = (store: "kv" | "files", key: string, value: unknown) => tx(store, "readwrite", (s) => s.put(value, key));
const del = (store: "kv" | "files", key: string) => tx(store, "readwrite", (s) => s.delete(key));

// ---- Loading and syncing ----

async function readInfo(d: SealedDocument): Promise<DocMeta | null> {
  if (!session) return null;
  return openJson<DocMeta>(session.fileKey, d.meta, labels.meta(d.id)).catch(() => null);
}

async function withInfo(list: SealedDocument[], saved: Set<string>): Promise<Doc[]> {
  return Promise.all(list.map(async (d) => ({ ...d, info: await readInfo(d), saved: saved.has(d.id) })));
}

const sealedOnly = ({ info: _i, saved: _s, ...d }: Doc): SealedDocument => d;
const savedIds = async () => new Set((await tx("files", "readonly", (s) => s.getAllKeys())) as string[]);

let loading: Promise<void> | null = null;
/** Read this device's copy. Needs no connection. */
export function loadDocuments() {
  loading ??= (async () => {
    try {
      const [local, passkey, saved] = await Promise.all([get<DocumentsResponse>("kv", "list"), get<Passkey>("kv", "passkey"), savedIds()]);
      if (local?.vault) set({ vault: local.vault, docs: await withInfo(local.documents, saved), passkey: passkey?.vaultId === local.vault.id });
    } catch {
      /* storage unavailable (private window): documents still work online */
    }
    set({ loaded: true });
  })();
  return loading;
}

async function download(d: SealedDocument): Promise<Bytes> {
  const out = new Uint8Array(d.size);
  let at = 0;
  for (let n = 0; n < d.parts; n++) {
    let res: Response;
    try {
      res = await fetch(`/api/documents/${d.id}/parts/${n}`, { credentials: "same-origin" });
    } catch {
      reportNetwork(false);
      throw new ApiError(0, "You're offline");
    }
    if (!res.ok) throw new ApiError(res.status, "Couldn't download the document");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (at + bytes.length > d.size) throw new Error("The document is damaged");
    out.set(bytes, at);
    at += bytes.length;
  }
  if (at !== d.size) throw new Error("The document is damaged");
  return out;
}

let syncing: Promise<void> | null = null;
/** Bring this device up to date: the list, then any file it doesn't have yet. */
export function syncDocuments(): Promise<void> {
  syncing ??= doSync().finally(() => (syncing = null));
  return syncing;
}

async function doSync() {
  await loadDocuments();
  const mine = epoch;
  let remote: DocumentsResponse;
  try {
    remote = await api<DocumentsResponse>("/documents");
  } catch {
    return; // offline: keep what's here
  }
  if (mine !== epoch) return;
  // Someone started over: the old copies and key are useless now.
  if (state.vault && state.vault.id !== remote.vault?.id) await eraseLocal();
  const now = epoch;
  const saved = await savedIds().catch(() => new Set<string>());
  const docs = await withInfo(remote.documents, saved);
  if (now !== epoch) return;
  set({ vault: remote.vault, docs, synced: true });
  try {
    await put("kv", "list", remote);
    const ids = new Set(remote.documents.map((d) => d.id));
    for (const id of saved) if (!ids.has(id)) await del("files", id);
  } catch {
    return; // nowhere to keep them
  }
  const missing = remote.documents.filter((d) => !saved.has(d.id));
  if (!missing.length) return;
  // Ask the browser not to clear these when space runs low.
  void navigator.storage?.persist?.().catch(() => {});
  set({ downloading: true });
  try {
    for (const d of missing) {
      const bytes = await download(d);
      if (now !== epoch) return;
      await put("files", d.id, bytes);
      if (now !== epoch) return void (await del("files", d.id));
      markSaved(d.id);
    }
  } catch {
    /* the next sync picks up where this stopped */
  } finally {
    set({ downloading: false });
  }
}

const markSaved = (id: string) => set({ docs: state.docs.map((d) => (d.id === id ? { ...d, saved: true } : d)) });

/** Remove every trace from this device (signing out, or signed out from another device). */
export async function eraseLocal() {
  epoch++;
  lock();
  set({ vault: null, docs: [], passkey: false, synced: false });
  await Promise.all([tx("kv", "readwrite", (s) => s.clear()), tx("files", "readwrite", (s) => s.clear())]).catch(() => {});
}

// ---- Locking ----

export function lock() {
  session?.secret.fill(0);
  session = null;
  set({ unlocked: false, docs: state.docs.map((d) => ({ ...d, info: null })) });
}

async function start(secret: Bytes) {
  session = await openVault(secret);
  lastTouch = Date.now();
  const docs = await Promise.all(state.docs.map(async (d) => ({ ...d, info: await readInfo(d) })));
  set({ unlocked: true, docs });
}

const need = (): OpenVault => {
  if (!session) throw new Error("Documents are locked");
  return session;
};

export async function unlock(passphrase: string): Promise<boolean> {
  if (!state.vault) return false;
  const secret = await unlockKey(state.vault, passphrase);
  if (!secret) return false;
  await start(secret);
  return true;
}

let lastTouch = 0;
let hiddenAt = 0;
if (typeof window !== "undefined") {
  const touch = () => (lastTouch = Date.now());
  for (const e of ["pointerdown", "keydown", "wheel"]) window.addEventListener(e, touch, { passive: true, capture: true });
  // Timers stop while a phone sleeps, so the clock is also checked on the way back.
  const check = () => {
    if (!session) return;
    if ((hiddenAt && Date.now() - hiddenAt > LOCK_HIDDEN_MS) || Date.now() - lastTouch > LOCK_IDLE_MS) lock();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") hiddenAt = Date.now();
    else {
      check();
      hiddenAt = 0;
    }
  });
  setInterval(check, 15_000);
}

// ---- Setting up ----

const json = (method: string, body?: unknown): RequestInit => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const proven = (init: RequestInit): RequestInit => ({ ...init, headers: { [PROOF_HEADER]: need().proof } });

export async function createVault(passphrase: string) {
  const id = crypto.randomUUID();
  const secret = randomBytes(32);
  const { proof } = await openVault(secret);
  const key = await lockKey(secret, passphrase, id);
  await api("/documents/vault", json("POST", { id, ...key, proof }));
  const vault = { id, ...key };
  set({ vault, docs: [] });
  await put("kv", "list", { vault, documents: [] } satisfies DocumentsResponse).catch(() => {});
  await start(secret);
}

export async function changePassphrase(passphrase: string) {
  const vault = state.vault!;
  const key = await lockKey(need().secret, passphrase, vault.id);
  await api("/documents/vault/key", proven(json("PUT", key)));
  set({ vault: { id: vault.id, ...key } });
  await saveList();
}

export async function resetVault(password: string) {
  await api("/documents/vault/reset", json("POST", { password }));
  await eraseLocal();
  set({ synced: true });
}

const saveList = () => put("kv", "list", { vault: state.vault, documents: state.docs.map(sealedOnly) } satisfies DocumentsResponse).catch(() => {});

// ---- Face ID / fingerprint ----
// A passkey made on this device hands back the same secret each time Face ID passes (the
// WebAuthn "PRF" extension). That secret encrypts the vault key kept here. It isn't a
// login: the passkey opens nothing except this device's copy.

type Prf = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };

export const passkeySupported = async () => {
  try {
    return await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
};

async function askPasskey(credentialId: Bytes, salt: Bytes): Promise<Bytes | null> {
  const got = (await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(32),
      allowCredentials: [{ type: "public-key", id: credentialId, transports: ["internal"] }],
      userVerification: "required",
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  const first = (got?.getClientExtensionResults() as Prf | undefined)?.prf?.results?.first;
  return first ? new Uint8Array(first) : null;
}

export async function addPasskey() {
  const vaultId = state.vault!.id;
  const salt = randomBytes(32);
  const made = (await navigator.credentials.create({
    publicKey: {
      challenge: randomBytes(32),
      rp: { name: "Travel Plan" },
      user: { id: randomBytes(16), name: "Travel documents", displayName: "Travel documents" },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 },
      ],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!made) throw new Error("Couldn't set that up");
  const credentialId = new Uint8Array(made.rawId);
  const prf = (made.getClientExtensionResults() as Prf).prf;
  const secret = prf?.results?.first ? new Uint8Array(prf.results.first) : prf?.enabled ? await askPasskey(credentialId, salt) : null;
  if (!secret) throw new Error("This device can't unlock documents that way. Use the passphrase.");
  const kek = await keyFromSecret(secret, "travelplan:v1:passkey");
  const wrapped = await seal(kek, need().secret, labels.passkey(vaultId));
  await put("kv", "passkey", { vaultId, credentialId, salt, wrapped } satisfies Passkey);
  set({ passkey: true });
}

export async function unlockWithPasskey(): Promise<boolean> {
  const p = await get<Passkey>("kv", "passkey");
  if (!p || p.vaultId !== state.vault?.id) return false;
  const secret = await askPasskey(p.credentialId, p.salt);
  if (!secret) return false;
  const kek = await keyFromSecret(secret, "travelplan:v1:passkey");
  await start(await open(kek, p.wrapped, labels.passkey(p.vaultId)));
  return true;
}

export async function removePasskey() {
  await del("kv", "passkey");
  set({ passkey: false });
}

// ---- Documents ----

export async function addDocument(file: File, info: DocMeta, onProgress: (done: number) => void) {
  if (file.size > MAX_FILE_BYTES) throw new Error(`Files must be under ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  if (!file.size) throw new Error("That file is empty");
  const { fileKey, proof } = need();
  const id = crypto.randomUUID();
  const sealed = await seal(fileKey, new Uint8Array(await file.arrayBuffer()), labels.file(id));
  const meta = await sealJson(fileKey, info, labels.meta(id));
  // The screen may lock during a slow upload; everything sent from here on is already sealed.
  const headers = { [PROOF_HEADER]: proof };
  await api("/documents", { ...json("POST", { id, meta, size: sealed.length }), headers });
  const parts = partCount(sealed.length);
  try {
    for (let n = 0; n < parts; n++) {
      await api(`/documents/${id}/parts/${n}`, {
        method: "PUT",
        body: sealed.subarray(n * PART_BYTES, (n + 1) * PART_BYTES),
        headers: { ...headers, "Content-Type": "application/octet-stream" },
      });
      onProgress((n + 1) / parts);
    }
    const mine = epoch;
    const done = await api<SealedDocument>(`/documents/${id}/ready`, { method: "POST", headers });
    if (mine !== epoch) return;
    const saved = await put("files", id, sealed).then(() => true, () => false);
    set({ docs: [...state.docs.filter((d) => d.id !== id), { ...done, info: await readInfo(done), saved }] });
    await saveList();
    void navigator.storage?.persist?.().catch(() => {});
  } catch (err) {
    await api(`/documents/${id}`, { method: "DELETE", headers }).catch(() => {});
    throw err;
  }
}

export async function editDocument(id: string, info: DocMeta) {
  const meta = await sealJson(need().fileKey, info, labels.meta(id));
  const d = await api<SealedDocument>(`/documents/${id}`, proven(json("PATCH", { meta })));
  set({ docs: state.docs.map((x) => (x.id === id ? { ...x, ...d, info } : x)) });
  await saveList();
}

export async function deleteDocument(id: string) {
  await api(`/documents/${id}`, proven(json("DELETE")));
  set({ docs: state.docs.filter((d) => d.id !== id) });
  await saveList();
  await del("files", id).catch(() => {});
}

/** The decrypted file, from this device when it's here. Only ever held in memory. */
export async function openDocument(d: Doc): Promise<Bytes> {
  const { fileKey } = need();
  const local = await get<Bytes>("files", d.id).catch(() => undefined);
  const sealed = local ?? (await download(d));
  if (!local) await put("files", d.id, sealed).then(() => markSaved(d.id), () => {});
  return open(fileKey, sealed, labels.file(d.id));
}
