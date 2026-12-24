import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "@fontsource-variable/fredoka";
import "@fontsource-variable/nunito";
import "./index.css";
import { boot } from "./lib/session.js";
import { initTheme } from "./lib/theme.js";

initTheme();
void boot();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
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
