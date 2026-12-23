// PDFs drawn by pdf.js: iPhone home-screen apps show only the first page of a PDF, and
// can't show one offline. Loaded only when a PDF is opened.
import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import type { Bytes } from "../lib/vault-crypto.js";

GlobalWorkerOptions.workerSrc = workerUrl;

function Page({ pdf, n, ratio }: { pdf: PDFDocumentProxy; n: number; ratio: number }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(n === 1);
  const [shape, setShape] = useState(ratio);
  const [width, setWidth] = useState(0);

  // Draw pages only around the visible one; phones cap how much canvas an app may use.
  useEffect(() => {
    const el = box.current!;
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: "100% 0px" });
    const ro = new ResizeObserver(() => setWidth(Math.round(el.clientWidth)));
    io.observe(el);
    ro.observe(el);
    return () => {
      io.disconnect();
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    const el = canvas.current;
    if (!near || !width || !el) return;
    let stopped = false;
    let task: { cancel: () => void } | null = null;
    void (async () => {
      const page = await pdf.getPage(n);
      if (stopped) return;
      const base = page.getViewport({ scale: 1 });
      setShape(base.height / base.width);
      // Sharp enough to pinch into, within the canvas limit of older iPhones
      const target = Math.min(width * Math.max(2, window.devicePixelRatio), 2400);
      const viewport = page.getViewport({ scale: target / base.width });
      el.width = Math.round(viewport.width);
      el.height = Math.round(viewport.height);
      const render = page.render({ canvas: el, viewport });
      task = render;
      await render.promise;
    })().catch(() => {});
    return () => {
      stopped = true;
      task?.cancel();
      el.width = el.height = 0;
    };
  }, [pdf, n, near, width]);

  return (
    <div ref={box} className="w-full overflow-hidden rounded-lg bg-white shadow-pop" style={{ aspectRatio: `1 / ${shape}` }}>
      <canvas ref={canvas} className="block h-full w-full" role="img" aria-label={`Page ${n}`} />
    </div>
  );
}

export default function PdfPages({ data }: { data: Bytes }) {
  const [doc, setDoc] = useState<{ pdf: PDFDocumentProxy; ratio: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const task = getDocument({
      data: data.slice(), // pdf.js takes the buffer away
      cMapUrl: `${__PDFJS_BASE__}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${__PDFJS_BASE__}standard_fonts/`,
      iccUrl: `${__PDFJS_BASE__}iccs/`,
      wasmUrl: `${__PDFJS_BASE__}wasm/`,
      useWasm: false,
    });
    let gone = false;
    task.promise
      .then(async (pdf) => {
        const v = (await pdf.getPage(1)).getViewport({ scale: 1 });
        if (!gone) setDoc({ pdf, ratio: v.height / v.width });
      })
      .catch((err: Error) => {
        if (!gone) setError(err.name === "PasswordException" ? "This PDF has its own password. Use Share to open it in another app." : "Couldn't read this PDF. Use Share to open it in another app.");
      });
    return () => {
      gone = true;
      void task.destroy();
    };
  }, [data]);

  if (error) return <p className="py-10 text-center text-white/80">{error}</p>;
  if (!doc) return <p className="py-10 text-center text-white/80">Opening…</p>;
  return (
    <div className="flex w-full flex-col gap-3">
      {Array.from({ length: doc.pdf.numPages }, (_, i) => (
        <Page key={i} pdf={doc.pdf} n={i + 1} ratio={doc.ratio} />
      ))}
    </div>
  );
}
