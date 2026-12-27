import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Share, X } from "lucide-react";
import type { DiaryMedia } from "../../../shared/diary.js";
import type { User } from "../../../shared/items.js";
import { mediaBlob, useMediaUrl } from "../../lib/diary.js";
import { fmtDate } from "../../lib/format.js";
import { Avatar } from "../ui.js";

function Slide({ photo, near }: { photo: DiaryMedia; near: boolean }) {
  const url = useMediaUrl(photo.id, { when: near });
  const tiny = useMediaUrl(photo.id, { small: true, when: near && !url });
  return (
    <div className="grid h-full w-full shrink-0 snap-center place-items-center px-2">
      {url || tiny ? (
        <img src={(url || tiny)!} alt="" className="max-h-full max-w-full rounded-lg object-contain" />
      ) : (
        <span className="text-white/70">{url === null ? "This photo isn't on this device yet." : ""}</span>
      )}
    </div>
  );
}

/** A day's photos, full screen. Swipe between them. Always dark, whatever the theme. */
export function Viewer({ photos, start, users, onClose }: { photos: DiaryMedia[]; start: number; users: User[]; onClose: () => void }) {
  const [at, setAt] = useState(start);
  const strip = useRef<HTMLDivElement>(null);
  const photo = photos[at] ?? photos[0];
  const who = users.find((u) => u.id === photo.userId);
  const go = (i: number, smooth = true) => {
    void strip.current?.scrollTo({ left: i * strip.current.clientWidth, behavior: smooth ? "smooth" : "instant" });
  };

  // Braces matter: newer browsers return a promise from scrollTo, and React would run it as a cleanup.
  useEffect(() => {
    go(start, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") go(Math.min(photos.length - 1, at + 1));
      if (e.key === "ArrowLeft") go(Math.max(0, at - 1));
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [at, photos.length, onClose]);

  const share = async () => {
    const blob = await mediaBlob(photo.id).catch(() => null);
    if (!blob) return;
    const file = new File([blob], `${photo.day}.jpg`, { type: "image/jpeg" });
    if (window.matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] }).catch(() => {});
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  const tool = "grid h-11 w-11 shrink-0 place-items-center rounded-full text-white hover:bg-white/10";
  return (
    <div role="dialog" aria-label="Photos" className="fixed inset-0 z-[60] flex flex-col bg-[#17131a]">
      <div className="flex items-center gap-2 px-2 pt-[max(env(safe-area-inset-top),8px)] pb-2">
        <button onClick={onClose} className={tool} aria-label="Close">
          <X size={22} />
        </button>
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2 font-display font-semibold text-white">
          {who && <Avatar name={who.name} color={who.color} size={24} />}
          {fmtDate(photo.day, { weekday: "short", day: "numeric", month: "short" })}
        </div>
        <button onClick={share} className={tool} aria-label="Share or save">
          <Share size={20} />
        </button>
      </div>
      <div
        ref={strip}
        onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
        className="flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overscroll-contain [scrollbar-width:none]"
      >
        {photos.map((p, i) => (
          <Slide key={p.id} photo={p} near={Math.abs(i - at) <= 1} />
        ))}
      </div>
      <div className="flex h-14 items-center justify-center gap-4 pb-[env(safe-area-inset-bottom)] text-sm font-bold text-white/80">
        {photos.length > 1 && (
          <>
            <button onClick={() => go(at - 1)} disabled={at === 0} className="hidden rounded-full p-2 hover:bg-white/10 disabled:opacity-30 sm:block" aria-label="Previous photo">
              <ChevronLeft size={20} />
            </button>
            <span className="tabular-nums">
              {at + 1} / {photos.length}
            </span>
            <button onClick={() => go(at + 1)} disabled={at === photos.length - 1} className="hidden rounded-full p-2 hover:bg-white/10 disabled:opacity-30 sm:block" aria-label="Next photo">
              <ChevronRight size={20} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
