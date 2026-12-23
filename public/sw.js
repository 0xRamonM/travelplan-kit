// Offline support: the app shell and its hashed files are cached here; the
// trip data itself lives in localStorage (React Query persistence), and
// documents in IndexedDB, encrypted (src/lib/vault.ts).
const CACHE = "travelplan-shell-v7";
const STATIC = ["/theme-init.js", "/apple-touch-icon.png", "/icon-192.png", "/favicon.png", "/manifest.webmanifest"];

// Hashed files the page needs, read from its HTML.
const assetsIn = (html) => [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];

/** Every file of the current build, including ones loaded later (the PDF reader). null if unknown. */
async function builtFiles() {
  try {
    const list = await (await fetch("/offline-files.json", { cache: "no-store" })).json();
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

/** Store a fresh copy of the page, fetch the build's files if missing, drop files from older builds. */
async function refreshShell(response) {
  const cache = await caches.open(CACHE);
  const html = await response.clone().text();
  await cache.put("/", response);
  const store = async (path) => {
    if (await cache.match(path, { ignoreVary: true })) return;
    try {
      const r = await fetch(path);
      // A missing file comes back as the app's page; never keep that under a file's name.
      if (r.ok && !(r.headers.get("content-type") || "").includes("text/html")) await cache.put(path, r);
    } catch {
      /* next time */
    }
  };
  // What the page needs to start comes first, then the rest a few at a time.
  const first = assetsIn(html);
  await Promise.all(first.map(store));
  const all = await builtFiles();
  // Unknown list, or a deploy landed in between: leave the older files alone.
  if (!all || !first.every((path) => all.includes(path))) return;
  for (let i = 0; i < all.length; i += 8) await Promise.all(all.slice(i, i + 8).map(store));
  const wanted = new Set(all);
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/assets/") && !wanted.has(path)) await cache.delete(req);
  }
}

self.addEventListener("install", (e) => {
  e.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(STATIC).catch(() => {});
      const res = await fetch("/", { cache: "no-store" }).catch(() => null);
      if (res && res.ok) await refreshShell(res);
    })(),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  );
  self.clients.claim();
});

const cacheFirst = (e) =>
  e.respondWith(
    // ignoreVary: module scripts send an Origin header the stored copy didn't have.
    caches.match(e.request, { ignoreVary: true }).then(
      (hit) =>
        hit ||
        fetch(e.request).then((res) => {
          if (res.ok || res.type === "opaque") {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        }),
    ),
  );

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.pathname.startsWith("/api/")) return;
  // Vite dev server modules are never cached.
  if (url.origin === self.location.origin && /^\/(@|src\/|node_modules\/)/.test(url.pathname)) return;

  if (req.mode === "navigate") {
    // Network first so deploys show up right away; the cached page opens offline.
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) e.waitUntil(refreshShell(res.clone()));
          return res;
        })
        .catch(async () => (await caches.match("/", { ignoreVary: true })) || Response.error()),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/") || STATIC.includes(url.pathname) || /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
    cacheFirst(e);
  }
});

// ---- Push notifications ----

self.addEventListener("push", (e) => {
  let data = {};
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    data = { title: "Travel Plan", body: e.data ? e.data.text() : "" };
  }
  e.waitUntil(
    self.registration.showNotification(data.title || "Travel Plan", {
      body: data.body || "",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: data.tag,
      data: { url: data.url || "/#inbox" },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const target = new URL(e.notification.data?.url || "/", self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      const open = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        open.navigate(target).catch(() => {});
        return open.focus();
      }
      return self.clients.openWindow(target);
    }),
  );
});
