import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import { App } from "./App.js";
import "./index.css";
import { initTheme } from "./lib/theme.js";

initTheme();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Never garbage-collect: the trip must survive offline cold starts. (A
      // finite gcTime over ~24.8 days overflows setTimeout and fires at once,
      // which wiped freshly restored data before the app could use it.)
      gcTime: Infinity,
      refetchOnWindowFocus: true,
      // Offline (status 0) or 4xx: don't hammer; the network watcher refetches when we're back.
      retry: (count, err) => count < 2 && !(err instanceof Error && "status" in err && (err as { status: number }).status < 500),
      networkMode: "offlineFirst",
    },
  },
});

// Keep the itinerary in localStorage so the app still shows the plan with no signal.
const persister = createSyncStoragePersister({
  storage: (() => {
    try {
      return window.localStorage;
    } catch {
      return undefined;
    }
  })(),
  key: "travelplan-cache",
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        maxAge: 1000 * 60 * 60 * 24 * 30,
        buster: "v1",
        // Keep anything that has data, even after a failed offline refresh
        // (React Query marks those "error", and the default would drop them).
        dehydrateOptions: { shouldDehydrateQuery: (q) => q.state.data !== undefined },
      }}
    >
      <App />
    </PersistQueryClientProvider>
  </StrictMode>,
);

// The service worker keeps the app loadable offline and receives push notifications.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
}

// Home-screen apps on iOS resume instead of reloading, so they can run an old
// build for days. When the app comes back to the foreground, check whether a
// newer build is deployed and reload into it.
if (import.meta.env.PROD) {
  const currentScript = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute("src");
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible" || !navigator.onLine) return;
    try {
      const html = await (await fetch("/", { cache: "no-store" })).text();
      const latest = /<script[^>]+src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
      const running = currentScript();
      if (latest && running && latest !== running) window.location.reload();
    } catch {
      /* offline or flaky network: try again next time */
    }
  });
}
