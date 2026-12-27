// Are we actually online? navigator.onLine misses "connected but no data"
// (planes, weak signal), so a failed request also counts as offline until a
// request gets through again.
import { useSyncExternalStore } from "react";
import { onlineManager } from "@tanstack/react-query";

let requestsFailing = false;
const listeners = new Set<() => void>();

const isOnline = () => navigator.onLine && !requestsFailing;
export const isOnlineNow = isOnline;
/** Runs once, the next time there's a connection. Returns a way to cancel. */
export function onOnline(fn: () => void): () => void {
  const check = () => {
    if (!isOnline()) return;
    listeners.delete(check);
    fn();
  };
  listeners.add(check);
  return () => void listeners.delete(check);
}
const emit = () => {
  // Paused queries resume (and refetch) as soon as we're back.
  onlineManager.setOnline(isOnline());
  listeners.forEach((l) => l());
};

export function reportNetwork(ok: boolean) {
  if (requestsFailing === !ok) return;
  requestsFailing = !ok;
  emit();
}

let probe: ReturnType<typeof setInterval> | null = null;
function startProbe() {
  if (probe) return;
  probe = setInterval(async () => {
    if (!requestsFailing || !navigator.onLine) return;
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      if (res.ok) reportNetwork(true);
    } catch {
      /* still offline */
    }
  }, 20_000);
}

/** One quick request on startup: a cold open with no signal shows "offline" at once. */
async function checkNow() {
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    reportNetwork(res.ok);
  } catch {
    reportNetwork(false);
  }
}

if (typeof window !== "undefined") {
  void checkNow();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void checkNow();
  });
  window.addEventListener("online", () => {
    requestsFailing = false;
    emit();
  });
  window.addEventListener("offline", emit);
  startProbe();
}

export function useOnline() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      window.addEventListener("online", cb);
      window.addEventListener("offline", cb);
      return () => {
        listeners.delete(cb);
        window.removeEventListener("online", cb);
        window.removeEventListener("offline", cb);
      };
    },
    isOnline,
  );
}

export const OFFLINE_HINT = "Needs a connection";
