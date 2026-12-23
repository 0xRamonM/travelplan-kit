import { lazy, Suspense, useEffect, useState } from "react";
import { Check, Copy, Pencil, Share, Trash2, X, ZoomIn, ZoomOut } from "lucide-react";
import { deleteDocument, openDocument, type Doc } from "../lib/vault.js";
import { OFFLINE_HINT, useOnline } from "../lib/network.js";
import type { Bytes } from "../lib/vault-crypto.js";
import { cx } from "./ui.js";

const PdfPages = lazy(() => import("./PdfPages.js"));

function CopyNote({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() =>
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
      className="flex w-full items-start gap-3 rounded-2xl bg-white/10 px-4 py-3 text-left text-white"
    >
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words select-text">{text}</span>
      {copied ? <Check size={18} className="mt-0.5 shrink-0" /> : <Copy size={18} className="mt-0.5 shrink-0 opacity-70" />}
    </button>
  );
}

/** One document, full screen. Always dark, whatever the theme. */
export function DocumentViewer({ doc, onClose, onEdit }: { doc: Doc; onClose: () => void; onEdit: () => void }) {
  const info = doc.info!;
  const online = useOnline();
  const [data, setData] = useState<Bytes | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const isPdf = info.fileType === "application/pdf";

  useEffect(() => {
    let gone = false;
    let made: string | null = null;
    openDocument(doc)
      .then((bytes) => {
        if (gone) return;
        setData(bytes);
        if (!isPdf) setUrl((made = URL.createObjectURL(new Blob([bytes], { type: info.fileType }))));
      })
      .catch((err) => {
        if (!gone) setError(err instanceof Error && err.message === "You're offline" ? "This one isn't on this device yet. It downloads next time you're online." : "Couldn't open this document.");
      });
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
    // The file itself never changes, only its details.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const share = async () => {
    if (!data) return;
    const file = new File([data], info.fileName, { type: info.fileType });
    // Phones: the share sheet (print, AirDrop, send to the front desk). Computers: a download.
    if (window.matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] }).catch(() => {});
      return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = info.fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  const remove = async () => {
    if (!confirm(`Delete "${info.title}" for everyone? This can't be undone.`)) return;
    try {
      await deleteDocument(doc.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't delete it");
    }
  };

  const tool = "grid h-11 w-11 shrink-0 place-items-center rounded-full text-white hover:bg-white/10 disabled:opacity-40";
  return (
    <div role="dialog" aria-label={info.title} className="fixed inset-0 z-[60] flex flex-col bg-[#17131a]">
      <div className="flex items-center gap-1 px-2 pt-[max(env(safe-area-inset-top),8px)] pb-2">
        <button onClick={onClose} className={tool} aria-label="Close">
          <X size={22} />
        </button>
        <div className="min-w-0 flex-1 truncate px-1 font-display text-lg font-semibold text-white">{info.title}</div>
        {!isPdf && (
          <button onClick={() => setZoomed((z) => !z)} disabled={!url} className={tool} aria-label={zoomed ? "Zoom out" : "Zoom in"}>
            {zoomed ? <ZoomOut size={20} /> : <ZoomIn size={20} />}
          </button>
        )}
        <button onClick={share} disabled={!data} className={tool} aria-label="Share or save">
          <Share size={20} />
        </button>
        <button onClick={onEdit} disabled={!online} title={online ? undefined : OFFLINE_HINT} className={tool} aria-label="Edit details">
          <Pencil size={19} />
        </button>
        <button onClick={remove} disabled={!online} title={online ? undefined : OFFLINE_HINT} className={tool} aria-label="Delete">
          <Trash2 size={19} />
        </button>
      </div>
      <div className="flex-1 overflow-auto overscroll-contain px-3 pb-[max(env(safe-area-inset-bottom),16px)]">
        <div className={cx("mx-auto flex min-h-full flex-col gap-3", zoomed ? "w-[250%] sm:w-[180%]" : "max-w-3xl")}>
          {info.note && !zoomed && <CopyNote text={info.note} />}
          {error && <p className="py-10 text-center text-white/80">{error}</p>}
          {!data && !error && <p className="py-10 text-center text-white/80">Opening…</p>}
          {url && (
            <img
              src={url}
              alt={info.title}
              onDoubleClick={() => setZoomed((z) => !z)}
              onError={() => setError("This device can't show this picture. Use Share to open it in another app.")}
              className={cx("my-auto w-full rounded-lg", !zoomed && "max-h-[80dvh] object-contain")}
            />
          )}
          {data && isPdf && (
            <Suspense fallback={<p className="py-10 text-center text-white/80">Opening…</p>}>
              <PdfPages data={data} />
            </Suspense>
          )}
        </div>
      </div>
    </div>
  );
}
