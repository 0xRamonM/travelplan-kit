// Who is signed in, and whether the app is open or locked.
//
// Everything this device keeps for offline use is encrypted with a key that only a Face ID
// approval gives back. Locking forgets that key and tells the server, which then refuses
// data until the next approval. Without Face ID on this device, nothing is kept on it.
//
// Unlocking needs no connection: the approval signs a challenge fetched earlier, and the
// signature is handed to the server the next time it can be reached.
import { useSyncExternalStore } from "react";
import type { SessionInfo } from "../../shared/auth.js";
import { keyFromSecret, labels, open, openJson, seal, sealJson, type Bytes } from "./crypto.js";
import { openStore } from "./idb.js";
import { reportNetwork } from "./network.js";
import { askPasskey, createPasskey, isPrompting, type Approval } from "./passkey.js";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const LOCK_AWAY_MS = 2 * 60_000;
const LOCK_IDLE_MS = 15 * 60_000;

export type SessionState = {
  phase: "starting" | "signedOut" | "locked" | "open";
  name: string | null;
  /** Face ID is set up here, so the trip is kept on this device */
  protected: boolean;
  /** Goes up on every unlock */
  opened: number;
  /** Shown on the lock or sign-in screen */
  notice: string | null;
  /** Chose "Not now" when offered Face ID (until the app is closed) */
  skipped: boolean;
};

/** What sits on the device unencrypted: enough to ask for Face ID, nothing about the trip. */
type Device = { userId: string; name: string; passkeyId: string; challenge: string; check: Bytes };

let state: SessionState = { phase: "starting", name: null, protected: false, opened: 0, notice: null, skipped: false };
let device: Device | null = null;
let info: SessionInfo | null = null;
let freshUntil = 0;
let localKey: CryptoKey | null = null;
// An approval the server hasn't seen yet
let pending: Approval | null = null;
// Goes up when this device's copy is erased, so writes already under way can't bring it back
let epoch = 0;

const store = openStore("travelplan-local", 1, ["kv", "sealed"] as const);
const listeners = new Set<() => void>();
const lockListeners = new Set<() => void>();
const eraseListeners = new Set<() => Promise<void>>();

function set(patch: Partial<SessionState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
export const useSession = () =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
export const onLock = (fn: () => void) => void lockListeners.add(fn);
export const onErase = (fn: () => Promise<void>) => void eraseListeners.add(fn);
/** The passkey this device unlocks with. */
export const currentPasskeyId = () => device?.passkeyId ?? null;
export const canAddPasskey = () => Date.now() < freshUntil;
export const accountPasskeys = () => info?.passkeyIds ?? [];

// ---- Talking to the server about the session ----

async function call<T>(path: string, method = "POST", body?: unknown, keepalive = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      keepalive,
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    reportNetwork(false);
    throw new ApiError(0, "You're offline");
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status >= 502 && res.status <= 504) throw new ApiError(0, "Can't reach the app right now");
  if (!res.ok) throw new ApiError(res.status, typeof data.error === "string" ? data.error : `Request failed (${res.status})`, data);
  return data as T;
}

function learn(i: SessionInfo) {
  info = i;
  if (i.fresh) freshUntil = Date.now() + 4 * 60_000;
  return rememberChallenge(i.challenge);
}
async function rememberChallenge(challenge: unknown) {
  if (typeof challenge !== "string") return;
  if (info) info = { ...info, challenge };
  if (!device) return;
  device = { ...device, challenge };
  await store.put("kv", "device", device).catch(() => {});
}

let handing: Promise<void> | null = null;
let locking: Promise<unknown> = Promise.resolve();
/** Every request waits for this: it hands over the approval that unlocks the session. */
export function ensureUnlocked(): Promise<void> {
  if (!pending) return handing ?? Promise.resolve();
  return (handing ??= handOver().finally(() => (handing = null)));
}
async function handOver() {
  // A lock still on its way must not arrive after this.
  await locking;
  const approval = pending;
  if (!approval) return;
  try {
    const next = await call<SessionInfo>("/auth/unlock", "POST", approval.json);
    if (pending === approval) pending = null;
    await learn(next);
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    if (err.status === 401) await signedOutElsewhere();
    if (err.status === 409) {
      if (pending === approval) pending = null;
      await rememberChallenge(err.body.challenge);
      // Another tab may have unlocked already; if not, ask once more.
      if (err.body.locked !== false) lock("One more time, please.");
      else return;
    }
    throw err;
  }
}

/** The server says this session is locked. */
export function lockedByServer() {
  lock(null, false);
}

export async function signedOutElsewhere() {
  if (state.phase === "signedOut") return;
  await erase();
  set({ phase: "signedOut", name: null, notice: "You were signed out on this device." });
}

// ---- Starting ----

let booting: Promise<void> | null = null;
export const boot = () => (booting ??= start());
async function start() {
  // Copies from before the lock existed, which weren't encrypted
  try {
    localStorage.removeItem("travelplan-cache");
    indexedDB.deleteDatabase("travelplan-faceid-test");
  } catch {
    /* storage unavailable */
  }
  device = (await store.get<Device>("kv", "device").catch(() => undefined)) ?? null;
  if (device) return set({ phase: "locked", name: device.name, protected: true });
  await askServer();
}

const SIGNED_OUT = "tp:signOut";
const flag = (on?: boolean) => {
  try {
    if (on === undefined) return localStorage.getItem(SIGNED_OUT) !== null;
    if (on) localStorage.setItem(SIGNED_OUT, "1");
    else localStorage.removeItem(SIGNED_OUT);
  } catch {
    /* storage unavailable */
  }
  return false;
};

export const skipFaceId = (skipped: boolean) => set({ skipped });

/** No key on this device: only the server knows whether we're signed in. */
export async function askServer() {
  try {
    // Signed out without a connection: finish that before anything else.
    if (flag()) await call("/auth/logout");
    flag(false);
    const i = await call<SessionInfo>("/auth/me", "GET");
    await learn(i);
    set({ phase: i.locked ? "locked" : "open", name: i.user.name, protected: false, opened: state.opened + 1, notice: null });
  } catch (err) {
    const offline = err instanceof ApiError && err.status !== 401;
    set({ phase: "signedOut", notice: offline ? "You're offline. Connect once to sign in." : null });
  }
}

// ---- Opening ----

const keyOf = (secret: Bytes) => keyFromSecret(secret, "travelplan:v2:local");

/** Keep this device's copy under the key this approval gives. */
async function adopt(secret: Bytes, passkeyId: string, i: SessionInfo) {
  const key = await keyOf(secret);
  const same = device?.passkeyId === passkeyId && (await open(key, device.check, labels.local("check")).then(() => true, () => false));
  if (!same) await erase();
  device = { userId: i.user.id, name: i.user.name, passkeyId, challenge: i.challenge, check: same ? device!.check : await seal(key, new Uint8Array(1), labels.local("check")) };
  localKey = await store.put("kv", "device", device).then(() => key, () => null);
  if (!localKey) device = null;
  // Ask the browser not to clear the copy when space runs low.
  void navigator.storage?.persist?.().catch(() => {});
}

function opened() {
  touched = Date.now();
  set({ phase: "open", name: device?.name ?? info?.user.name ?? null, protected: Boolean(localKey), opened: state.opened + 1, notice: null });
}

export async function unlock() {
  if (device) {
    const d = device;
    const approval = await askPasskey({ ids: [d.passkeyId], purpose: "app", challenge: d.challenge });
    const key = await keyOf(approval.secret);
    await open(key, d.check, labels.local("check"));
    localKey = key;
    pending = approval;
    opened();
    void ensureUnlocked().catch(() => {});
    return;
  }
  // Signed in, but this device has no copy yet: the server has to agree first.
  if (!info) throw new Error("Sign in again");
  const approval = await askPasskey({ ids: info.passkeyIds, purpose: "app", challenge: info.challenge });
  await enter("/auth/unlock", approval);
}

async function enter(path: string, approval: Approval) {
  let i: SessionInfo;
  try {
    i = await call<SessionInfo>(path, "POST", approval.json);
  } catch (err) {
    if (err instanceof ApiError) await rememberChallenge(err.body.challenge);
    throw err;
  }
  flag(false);
  await adopt(approval.secret, approval.id, i);
  await learn(i);
  opened();
}

export async function signInWithPasskey() {
  const { challenge } = await call<{ challenge: string }>("/auth/passkey/challenge");
  await enter("/auth/passkey/login", await askPasskey({ ids: [], purpose: "app", challenge }));
}

/** Opens the trip, but without the key: nothing is read from or kept on this device. */
export async function signInWithPassword(email: string, password: string) {
  const i = await call<SessionInfo>("/auth/login", "POST", { email, password });
  flag(false);
  if (device && device.userId !== i.user.id) await erase();
  pending = null;
  await learn(i);
  opened();
}

/** Prove it's you again, just before a sensitive change. */
export async function confirmPassword(password: string) {
  await learn(await call<SessionInfo>("/auth/login", "POST", { email: info!.user.email, password }));
}
export async function confirmFaceId() {
  if (!device) throw new Error("Sign out and in again to do this");
  await ensureUnlocked();
  const approval = await askPasskey({ ids: [device.passkeyId], purpose: "app", challenge: device.challenge });
  try {
    await learn(await call<SessionInfo>("/auth/unlock", "POST", approval.json));
  } catch (err) {
    if (err instanceof ApiError) await rememberChallenge(err.body.challenge);
    throw err;
  }
}

let half: { id: string } | null = null;
/** Set up Face ID on this device. */
export async function setUpFaceId() {
  const i = info!;
  let secret: Bytes | null = null;
  if (!half) {
    const made = await createPasskey({ user: { id: i.user.id, name: i.user.email }, challenge: i.challenge, exclude: i.passkeyIds });
    if (!made.supportsSecret) throw new Error("That passkey can't protect data. Try again and choose Apple Passwords (or Google Password Manager).");
    try {
      await learn(await call<SessionInfo>("/passkeys", "POST", made.json));
    } catch (err) {
      if (err instanceof ApiError) await rememberChallenge(err.body.challenge);
      throw err;
    }
    half = { id: made.id };
    secret = made.secret;
  }
  // Some devices give the secret only on the second approval.
  secret ??= (await askPasskey({ ids: [half.id], purpose: "app", challenge: info!.challenge })).secret;
  await adopt(secret, half.id, info!);
  half = null;
  opened();
}

// ---- Locking and leaving ----

export function lock(notice: string | null = null, tellServer = true) {
  if (state.phase !== "open" || (!device && !info?.passkeyIds.length)) return;
  localKey = null;
  pending = null;
  freshUntil = 0;
  lockListeners.forEach((l) => l());
  set({ phase: "locked", notice });
  if (tellServer) locking = call("/auth/lock", "POST", undefined, true).catch(() => {});
}

/** Remove every trace of the trip from this device. */
async function erase() {
  epoch++;
  localKey = null;
  pending = null;
  device = null;
  lockListeners.forEach((l) => l());
  await Promise.all([store.clear("kv"), store.clear("sealed"), ...[...eraseListeners].map((e) => e())]).catch(() => {});
}

export async function signOut() {
  await locking;
  await call("/auth/logout").catch(() => flag(true));
  await erase();
  info = null;
  set({ phase: "signedOut", name: null, protected: false, notice: null, skipped: false });
}

let touched = Date.now();
let hiddenAt = 0;
if (typeof window !== "undefined") {
  for (const e of ["pointerdown", "keydown", "wheel"]) window.addEventListener(e, () => (touched = Date.now()), { passive: true, capture: true });
  // Timers stop while a phone sleeps, so the clock is also checked on the way back.
  const check = () => {
    if (isPrompting()) return;
    if ((hiddenAt && Date.now() - hiddenAt > LOCK_AWAY_MS) || Date.now() - touched > LOCK_IDLE_MS) lock();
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

// ---- The encrypted copy ----

export async function readLocal<T>(name: string): Promise<T | undefined> {
  if (!localKey) return undefined;
  const key = localKey;
  const sealed = await store.get<string>("sealed", name).catch(() => undefined);
  return sealed === undefined ? undefined : openJson<T>(key, sealed, labels.local(name)).catch(() => undefined);
}

export async function writeLocal(name: string, value: unknown): Promise<void> {
  if (!localKey) return;
  const mine = epoch;
  const sealed = await sealJson(localKey, value, labels.local(name));
  if (mine === epoch) await store.put("sealed", name, sealed).catch(() => {});
}

export const localNames = () => (localKey ? store.keys("sealed").catch(() => []) : Promise.resolve([]));
export const removeLocal = (name: string) => store.del("sealed", name).catch(() => {});

/** Encrypt or read a file kept elsewhere on this device (photos, recordings). Null without the key. */
export const sealLocal = async (name: string, data: Bytes) => (localKey ? seal(localKey, data, labels.local(name)) : null);
export const openLocal = async (name: string, sealed: Bytes) => (localKey ? open(localKey, sealed, labels.local(name)).catch(() => null) : null);
/** The key is in memory: what's saved now ends up on this device. */
export const holdsKey = () => localKey !== null;
