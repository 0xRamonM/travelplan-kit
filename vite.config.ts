import { createReadStream, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const PDFJS = "node_modules/pdfjs-dist";
const pdfVersion = JSON.parse(readFileSync(`${PDFJS}/package.json`, "utf8")).version as string;
const pdfBase = `/assets/pdfjs-${pdfVersion}/`;
// Fonts and decoders some PDFs need. No WebAssembly: the Content-Security-Policy forbids it.
const pdfFiles = ["cmaps", "standard_fonts", "iccs", "wasm"].flatMap((dir) =>
  readdirSync(join(PDFJS, dir))
    .filter((f) => dir !== "wasm" || f.endsWith("_nowasm_fallback.js"))
    .filter((f) => !f.startsWith("LICENSE"))
    .map((f) => `${dir}/${f}`),
);

/** Serves pdf.js's data files, and lists every built file so the service worker can keep them all for offline use. */
const offlineFiles = (): Plugin => ({
  name: "offline-files",
  enforce: "post",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const file = req.url?.startsWith(pdfBase) ? req.url.slice(pdfBase.length).split("?")[0] : "";
      if (!pdfFiles.includes(file)) return next();
      if (file.endsWith(".js")) res.setHeader("Content-Type", "text/javascript");
      createReadStream(join(PDFJS, file)).pipe(res);
    });
  },
  generateBundle(_options, bundle) {
    const files = Object.keys(bundle).filter((f) => f.startsWith("assets/")).map((f) => `/${f}`);
    for (const f of pdfFiles) {
      this.emitFile({ type: "asset", fileName: `${pdfBase.slice(1)}${f}`, source: readFileSync(join(PDFJS, f)) });
      files.push(pdfBase + f);
    }
    this.emitFile({ type: "asset", fileName: "offline-files.json", source: JSON.stringify(files) });
  },
});

export default defineConfig({
  plugins: [react(), tailwindcss(), offlineFiles()],
  define: { __PDFJS_BASE__: JSON.stringify(pdfBase) },
  build: { chunkSizeWarningLimit: 900 },
  server: {
    port: 5173,
    proxy: { "/api": { target: `http://localhost:${process.env.API_PORT ?? 8787}`, changeOrigin: false } },
  },
  // `npm run preview` serves the production build (service worker included) against the local API.
  preview: {
    port: 4173,
    proxy: { "/api": { target: `http://localhost:${process.env.API_PORT ?? 8787}`, changeOrigin: false } },
  },
});
