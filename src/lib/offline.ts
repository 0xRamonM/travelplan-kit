// The whole trip, kept on this device for when there's no signal: encrypted, and only
// readable while the app is unlocked (src/lib/session.ts).
import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";
import type { InboxEmail } from "../../shared/items.js";
import type { DiaryResponse } from "../../shared/diary.js";
import { api, chatHistory } from "./api.js";
import { copyDiaryFiles, diaryQuery } from "./diary.js";
import { localNames, readLocal, removeLocal, writeLocal } from "./session.js";
import { syncDocuments } from "./vault.js";

const CACHE = "cache";
const BODY = "email:";
const WRITE_EVERY_MS = 1000;

/** Saves React Query's data, at most once a second and right away when the app is put aside. */
export function encryptedPersister(): Persister & { stop: () => void } {
  let latest: PersistedClient | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const client = latest;
    latest = null;
    return client ? writeLocal(CACHE, client) : Promise.resolve();
  };
  const onHide = () => document.visibilityState === "hidden" && void flush();
  document.addEventListener("visibilitychange", onHide);
  return {
    persistClient: (client) => {
      latest = client;
      timer ??= setTimeout(() => void flush(), WRITE_EVERY_MS);
    },
    restoreClient: () => readLocal<PersistedClient>(CACHE),
    removeClient: () => removeLocal(CACHE),
    stop: () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onHide);
    },
  };
}

type Body = { text: string };
/** An email's text never changes, so this device's copy is as good as the server's. */
export async function emailBody(id: string): Promise<Body> {
  const copy = await readLocal<Body>(BODY + id);
  if (copy) return copy;
  const body = await api<Body>(`/inbox/${id}/body`);
  void writeLocal(BODY + id, body);
  return body;
}

// Pages fetch their own data when opened; this fetches it for the pages nobody has opened yet.
const EVERYTHING = ["/items", "/ideas", "/expenses", "/rates", "/inbox", "/deadlines", "/checklists", "/notifications", "/memories", "/passkeys"];

let running: Promise<void> | null = null;
function copyEverything(qc: QueryClient) {
  return (running ??= (async () => {
    await Promise.all([
      ...EVERYTHING.map((path) => qc.prefetchQuery({ queryKey: [path.slice(1)], queryFn: () => api(path), staleTime: 60_000 })),
      qc.prefetchQuery({ ...chatHistory, staleTime: 60_000 }),
      qc.prefetchQuery({ ...diaryQuery, staleTime: 60_000 }),
      syncDocuments(),
    ]);
    // Photos can take a while; the rest doesn't wait for them.
    void copyDiaryFiles(qc.getQueryData<DiaryResponse>(["diary"])).catch(() => {});
    const emails = qc.getQueryData<InboxEmail[]>(["inbox"]);
    if (!emails) return;
    const have = new Set(await localNames());
    for (const e of emails) if (e.status !== "processing" && !have.has(BODY + e.id)) await emailBody(e.id);
    const ids = new Set(emails.map((e) => BODY + e.id));
    for (const name of have) if (name.startsWith(BODY) && !ids.has(name)) await removeLocal(name);
  })()
    .catch(() => {}) // the next time online picks up where this stopped
    .finally(() => (running = null)));
}

export function useOfflineCopy(enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    void copyEverything(qc);
    const onVisible = () => document.visibilityState === "visible" && void copyEverything(qc);
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled, qc]);
}
