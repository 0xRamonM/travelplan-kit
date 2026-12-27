// The diary on this device. Whatever you add is saved here first, encrypted, and sent when
// there's a connection, so a day without signal is never lost. What the server has comes
// through React Query like everything else; this adds what it hasn't received yet.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { DiaryMedia, DiaryNote, DiaryResponse } from "../../shared/diary.js";
import { addDays } from "../../shared/time.js";
import { api, ApiError, request } from "./api.js";
import { openStore } from "./idb.js";
import { isOnlineNow, onOnline } from "./network.js";
import { currentPasskeyId, holdsKey, localNames, onErase, onLock, openLocal, readLocal, removeLocal, sealLocal, writeLocal } from "./session.js";

type Op =
  | { t: "add"; media: DiaryMedia }
  | { t: "note"; day: string; text: string }
  | { t: "words"; id: string; text: string }
  | { t: "remove"; id: string };
/** `error`: the server refused it, and trying again by itself won't help. */
type Queued = { op: Op; error?: string };

const OUT = "diary-out:";
const KEEP_DAYS = 14; // full-size files of the last two weeks open offline, plus anything opened since
const keyOf = (op: Op) => (op.t === "note" ? `note:${op.day}` : `${op.t}:${op.t === "add" ? op.media.id : op.id}`);
const ORDER = ["add", "note", "words", "remove"];

let queue: ReadonlyMap<string, Queued> = new Map();
let loading: Promise<void> | null = null;
// Goes up when the app locks or this device's copy is erased, so work under way stops there.
let epoch = 0;
const listeners = new Set<() => void>();
const files = openStore("travelplan-diary", 1, ["files"] as const);
// Files that couldn't be kept on this device (no Face ID, no space) wait in memory
const held = new Map<string, Blob>();
const urls = new Map<string, Promise<string | null>>();
const made = new Set<string>();
// Work cut off by the app locking, done again right after the next unlock
let unfinished: (() => Promise<void>)[] = [];
const cutOff = (since: number, again: () => Promise<void>) => {
  if (!currentPasskeyId() || (holdsKey() && since === epoch)) return false;
  unfinished.push(again);
  return true;
};

function setQueue(change: (q: Map<string, Queued>) => void) {
  const next = new Map(queue);
  change(next);
  queue = next;
  listeners.forEach((l) => l());
}
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};

function forget() {
  epoch++;
  loading = null;
  queue = new Map();
  held.clear();
  urls.clear();
  for (const u of made) URL.revokeObjectURL(u);
  made.clear();
  listeners.forEach((l) => l());
}
onLock(forget);
onErase(async () => {
  forget();
  unfinished = [];
  await files.clear("files");
});

/** Read what's still waiting to be sent. */
export function loadDiary(): Promise<void> {
  return (loading ??= (async () => {
    const mineEpoch = epoch;
    const names = (await localNames()).filter((n) => n.startsWith(OUT));
    const saved = await Promise.all(names.map(async (n) => [n.slice(OUT.length), await readLocal<Queued>(n)] as const));
    if (mineEpoch !== epoch) return;
    setQueue((q) => {
      // Anything added while this was reading is newer.
      for (const [k, v] of saved) if (v && !q.has(k)) q.set(k, v);
    });
    if (!holdsKey()) return;
    const again = unfinished;
    unfinished = [];
    for (const work of again) void work();
  })());
}

async function enqueue(op: Op) {
  const key = keyOf(op);
  const entry: Queued = { op };
  setQueue((q) => q.set(key, entry));
  await writeLocal(OUT + key, entry);
  // Replaced or sent while it was being written
  if (queue.get(key) !== entry && !queue.has(key)) await removeLocal(OUT + key);
}
async function dequeue(key: string, entry?: Queued) {
  if (entry && queue.get(key) !== entry) return; // changed since: send that too
  setQueue((q) => q.delete(key));
  await removeLocal(OUT + key);
}

// ---- Files ----

const full = (id: string) => `diary:${id}`;
const smallOf = (id: string) => `diary:${id}:small`;

async function keep(name: string, blob: Blob): Promise<boolean> {
  if (!currentPasskeyId()) return false;
  const mineEpoch = epoch;
  try {
    const sealed = await sealLocal(name, new Uint8Array(await blob.arrayBuffer()));
    if (!sealed || mineEpoch !== epoch) return false;
    await files.put("files", name, { type: blob.type, sealed });
    // Locked meanwhile is fine, it's encrypted. Erased meanwhile isn't: nothing may stay behind.
    if (currentPasskeyId()) return true;
    await files.del("files", name);
    return false;
  } catch {
    return false;
  }
}
async function kept(name: string): Promise<Blob | null> {
  const f = await files.get<{ type: string; sealed: Uint8Array<ArrayBuffer> }>("files", name).catch(() => undefined);
  const data = f && (await openLocal(name, f.sealed));
  return data ? new Blob([data], { type: f.type }) : null;
}
async function drop(id: string) {
  for (const name of [full(id), smallOf(id)]) {
    held.delete(name);
    const url = await urls.get(name)?.catch(() => null);
    urls.delete(name);
    if (url && made.delete(url)) URL.revokeObjectURL(url);
    await files.del("files", name).catch(() => {});
  }
}

// A few downloads at a time, so a long diary doesn't choke a weak connection
let running = 0;
const queued: (() => void)[] = [];
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= 4) await new Promise<void>((go) => queued.push(go));
  running++;
  try {
    return await work();
  } finally {
    running--;
    queued.shift()?.();
  }
}
const download = (id: string, small: boolean) => slot(async () => (await request(`/diary/media/${id}${small ? "/small" : ""}`)).blob());

async function blobOf(id: string, small: boolean): Promise<Blob> {
  const name = small ? smallOf(id) : full(id);
  const here = held.get(name) ?? (await kept(name));
  if (here) return here;
  const blob = await download(id, small);
  void keep(name, blob);
  return blob;
}

/** An address for the page to show or play a file, from this device when it's here. Null if it can't be had now. */
export function mediaUrl(id: string, small = false): Promise<string | null> {
  const name = small ? smallOf(id) : full(id);
  const had = urls.get(name);
  if (had) return had;
  const mineEpoch = epoch;
  const url = blobOf(id, small).then(
    (blob) => {
      if (mineEpoch !== epoch) return null;
      const u = URL.createObjectURL(blob);
      made.add(u);
      return u;
    },
    () => {
      if (urls.get(name) === url) urls.delete(name); // ask again next time
      return null;
    },
  );
  urls.set(name, url);
  return url;
}
export const mediaBlob = (id: string) => blobOf(id, false);

/** undefined while loading, null if this device doesn't have it and is offline. */
export function useMediaUrl(id: string, { small = false, when = true } = {}): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>();
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!when) return;
    let gone = false;
    void mediaUrl(id, small).then((u) => !gone && setUrl(u));
    return () => void (gone = true);
  }, [id, small, when, again]);
  useEffect(() => (url === null ? onOnline(() => setAgain((n) => n + 1)) : undefined), [url]);
  return url;
}

// ---- Adding and changing ----

export async function addMedia(media: DiaryMedia, file: Blob, small: Blob | null): Promise<void> {
  const since = epoch;
  const again = () => addMedia(media, file, small);
  if (cutOff(since, again)) return;
  const names = [[full(media.id), file], ...(small ? [[smallOf(media.id), small]] : [])] as [string, Blob][];
  for (const [name, blob] of names) held.set(name, blob);
  // On this device before it counts as added: a closed app must not lose it.
  const safe = await Promise.all(names.map(([name, blob]) => keep(name, blob)));
  await enqueue({ t: "add", media });
  if (cutOff(since, again)) return;
  names.forEach(([name], i) => safe[i] && held.delete(name));
  void send();
}

export async function saveNote(day: string, text: string): Promise<void> {
  const since = epoch;
  const again = () => saveNote(day, text);
  if (cutOff(since, again)) return;
  await enqueue({ t: "note", day, text });
  if (cutOff(since, again)) return;
  void send();
}
export async function saveWords(id: string, text: string): Promise<void> {
  const since = epoch;
  const again = () => saveWords(id, text);
  if (cutOff(since, again)) return;
  await enqueue({ t: "words", id, text });
  if (cutOff(since, again)) return;
  void send();
}
export async function removeMedia(id: string) {
  await dequeue(`words:${id}`);
  // Never left this phone: nothing to tell the server, unless it's on its way right now.
  if (queue.has(`add:${id}`) && sendingKey !== `add:${id}`) await dequeue(`add:${id}`);
  else await enqueue({ t: "remove", id });
  await drop(id);
  void send();
}
export async function retryWriting(id: string) {
  if (!client) return;
  client.setQueryData<DiaryResponse>(["diary"], (d) => d && { ...d, media: d.media.map((m) => (m.id === id ? { ...m, state: "writing" } : m)) });
  await api(`/diary/media/${id}/retry`, { method: "POST" }).catch(() => {});
  await client.invalidateQueries({ queryKey: ["diary"] });
}

// ---- Sending ----

let client: QueryClient | null = null;
let sending: Promise<void> | null = null;
let sendingKey: string | null = null;

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

async function perform(op: Op): Promise<(d: DiaryResponse) => DiaryResponse> {
  if (op.t === "note") {
    const n = await api<DiaryNote>(`/diary/${op.day}/note`, json("PUT", { text: op.text }));
    return (d) => ({ ...d, notes: [...d.notes.filter((x) => !(x.day === n.day && x.userId === n.userId)), ...(n.text ? [n] : [])] });
  }
  if (op.t === "remove") {
    await api(`/diary/media/${op.id}`, { method: "DELETE" });
    return (d) => ({ ...d, media: d.media.filter((m) => m.id !== op.id) });
  }
  let m: DiaryMedia;
  if (op.t === "words") m = await api<DiaryMedia>(`/diary/media/${op.id}`, json("PATCH", { text: op.text }));
  else {
    const { media } = op;
    const [file, small] = await Promise.all([held.get(full(media.id)) ?? kept(full(media.id)), held.get(smallOf(media.id)) ?? kept(smallOf(media.id))]);
    if (!file) throw new ApiError(410, "This file is no longer on the phone");
    const form = new FormData();
    const { kind, type, width, height, seconds, peaks } = media;
    form.set("meta", JSON.stringify(kind === "photo" ? { kind, type, width, height } : { kind, type, seconds, peaks }));
    form.set("file", file, "file");
    if (small) form.set("small", small, "small");
    m = (await (await request(`/diary/${media.day}/media/${media.id}`, { method: "PUT", body: form })).json()) as DiaryMedia;
  }
  return (d) => ({ ...d, media: [...d.media.filter((x) => x.id !== m.id), m] });
}

/** Send what's waiting, oldest kinds first. Stops quietly when there's no connection. */
export function send(): Promise<void> {
  return (sending ??= (async () => {
    await loadDiary();
    const mineEpoch = epoch;
    for (;;) {
      if (!isOnlineNow() || mineEpoch !== epoch || !client) return;
      const next = [...queue].filter(([, e]) => !e.error).sort(([, a], [, b]) => ORDER.indexOf(a.op.t) - ORDER.indexOf(b.op.t))[0];
      if (!next) return;
      const [key, entry] = next;
      sendingKey = key;
      try {
        const apply = await perform(entry.op);
        if (mineEpoch !== epoch) return;
        // An answer already on its way doesn't have this change yet.
        await client.cancelQueries({ queryKey: ["diary"] });
        client.setQueryData<DiaryResponse>(["diary"], (d) => apply(d ?? { transcribes: false, notes: [], media: [] }));
        await dequeue(key, entry);
        if (entry.op.t === "add") for (const n of [full(entry.op.media.id), smallOf(entry.op.media.id)]) if (await kept(n)) held.delete(n);
      } catch (err) {
        const refused = err instanceof ApiError && err.status >= 400 && err.status < 500 && ![401, 408, 423, 429].includes(err.status);
        if (!refused) return; // no signal, or the server is having a moment: later
        const failed = { ...entry, error: err.message };
        if (queue.get(key) === entry) {
          setQueue((q) => q.set(key, failed));
          await writeLocal(OUT + key, failed);
        }
      } finally {
        sendingKey = null;
      }
    }
  })().finally(() => {
    sending = null;
    void client?.invalidateQueries({ queryKey: ["diary"] });
  }));
}

export const tryAgain = () => {
  setQueue((q) => q.forEach((e, k) => e.error && q.set(k, { op: e.op })));
  void send();
};
/** How many changes exist only on this device. */
export const unsent = () => queue.size;

// ---- Reading ----

const EMPTY: DiaryResponse = { transcribes: false, notes: [], media: [] };

export const diaryQuery = { queryKey: ["diary"], queryFn: () => api<DiaryResponse>("/diary") };

/** The whole diary, including what hasn't been sent yet. */
export function useDiary(me: string | undefined) {
  const { data, isPending } = useQuery({
    ...diaryQuery,
    refetchInterval: (q) => {
      const d = q.state.data;
      return d?.media.some((m) => m.state === "writing" || (m.state === "waiting" && d.transcribes)) ? 3000 : false;
    },
  });
  const waiting = useSyncExternalStore(subscribe, () => queue);
  return useMemo(() => {
    const d = data ?? EMPTY;
    let { notes, media } = d;
    for (const { op } of waiting.values()) {
      if (op.t === "add") media = [...media.filter((m) => m.id !== op.media.id), op.media];
      else if (op.t === "remove") media = media.filter((m) => m.id !== op.id);
      else if (op.t === "words") media = media.map((m) => (m.id === op.id ? { ...m, text: op.text, state: "ready" } : m));
      else if (me) notes = [...notes.filter((n) => !(n.day === op.day && n.userId === me)), ...(op.text.trim() ? [{ day: op.day, userId: me, text: op.text }] : [])];
    }
    // Removals of something added in the same breath come last.
    for (const { op } of waiting.values()) if (op.t === "remove") media = media.filter((m) => m.id !== op.id);
    media = [...media].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      loaded: !isPending || waiting.size > 0,
      transcribes: d.transcribes,
      notes,
      media,
      waiting: waiting.size,
      error: [...waiting.values()].find((e) => e.error)?.error ?? null,
      isWaiting: (id: string) => waiting.has(`add:${id}`),
    };
  }, [data, isPending, waiting, me]);
}
export type Diary = ReturnType<typeof useDiary>;

/** Keeps sending while the app is open. */
export function useDiarySync(online: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    client = qc;
    void loadDiary();
    if (!online) return;
    void send();
    const timer = setInterval(() => queue.size && void send(), 30_000);
    const onVisible = () => document.visibilityState === "visible" && void send();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [online, qc]);
}

/** Bring this device's files up to date: every small photo, and the last two weeks in full. */
export async function copyDiaryFiles(d: DiaryResponse | undefined) {
  if (!d || !currentPasskeyId()) return;
  const mineEpoch = epoch;
  const have = new Set(await files.keys("files").catch(() => [] as string[]));
  const since = addDays(new Date().toISOString().slice(0, 10), -KEEP_DAYS);
  const get = async (id: string, small: boolean) => {
    const name = small ? smallOf(id) : full(id);
    if (have.has(name) || mineEpoch !== epoch) return;
    await keep(name, await download(id, small));
  };
  const want: Promise<void>[] = [];
  for (const m of d.media) {
    if (m.kind === "photo") want.push(get(m.id, true));
    if (m.day >= since) want.push(get(m.id, false));
  }
  await Promise.allSettled(want);
  if (mineEpoch !== epoch) return;
  // Deleted on another device
  const ids = new Set(d.media.map((m) => m.id));
  for (const { op } of queue.values()) if (op.t === "add") ids.add(op.media.id);
  for (const name of have) if (!ids.has(name.split(":")[1])) await files.del("files", name).catch(() => {});
}
