import { useEffect, useRef, useState } from "react";
import type { DiaryMedia } from "../../../shared/diary.js";
import { useMediaUrl } from "../../lib/diary.js";
import { cx } from "../ui.js";

/** Loads when it's about to come into view: the small copy at once, the full one over it. */
export function Photo({ photo, small, className }: { photo: DiaryMedia; small?: boolean; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!box.current || near) return;
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), { rootMargin: "600px" });
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [near]);
  const tiny = useMediaUrl(photo.id, { small: true, when: near });
  const full = useMediaUrl(photo.id, { when: near && !small });
  const [sharp, setSharp] = useState(false);
  return (
    <span ref={box} className={cx("relative block overflow-hidden bg-line", className)}>
      {tiny && <img src={tiny} alt="" className={cx("absolute inset-0 h-full w-full object-cover", !small && !sharp && "blur-[2px]")} />}
      {full && !small && (
        <img src={full} alt="" onLoad={() => setSharp(true)} className={cx("absolute inset-0 h-full w-full object-cover transition-opacity duration-300", sharp ? "opacity-100" : "opacity-0")} />
      )}
    </span>
  );
}

/** Everyone's photos of one day. The arrangement follows how many there are and their shape. */
export function Collage({ photos, onOpen }: { photos: DiaryMedia[]; onOpen: (i: number) => void }) {
  const tall = (p: DiaryMedia) => (p.height ?? 1) > (p.width ?? 1);
  const n = photos.length;
  const cell = (p: DiaryMedia, i: number, className: string, style?: React.CSSProperties) => (
    <button key={p.id} onClick={() => onOpen(i)} aria-label={`Photo ${i + 1} of ${n}`} className={cx("min-w-0 overflow-hidden rounded-2xl outline-offset-2", className)} style={style}>
      <Photo photo={p} className="h-full w-full" />
    </button>
  );
  if (n === 1) {
    const p = photos[0];
    // Its own shape, within reason: no towers, no ribbons.
    const ratio = Math.min(1.6, Math.max(0.85, (p.width ?? 4) / (p.height ?? 3)));
    return cell(p, 0, "block w-full sm:max-h-[560px]", { aspectRatio: ratio });
  }
  if (n === 2) {
    const both = photos.every(tall) ? 1.45 : photos.some(tall) ? 1.7 : 2;
    return (
      <div className="grid grid-cols-2 gap-1.5" style={{ aspectRatio: both }}>
        {photos.map((p, i) => cell(p, i, "h-full"))}
      </div>
    );
  }
  if (n === 3)
    return (
      <div className="grid aspect-[3/2] grid-cols-3 grid-rows-2 gap-1.5">
        {photos.map((p, i) => cell(p, i, i === 0 ? "col-span-2 row-span-2" : ""))}
      </div>
    );
  if (n === 4)
    return (
      <div className="grid aspect-[4/3] grid-cols-2 grid-rows-2 gap-1.5">{photos.map((p, i) => cell(p, i, ""))}</div>
    );
  if (n === 5)
    return (
      <div className="grid aspect-[6/5] grid-cols-6 grid-rows-[3fr_2fr] gap-1.5">
        {photos.map((p, i) => cell(p, i, i < 2 ? "col-span-3" : "col-span-2"))}
      </div>
    );
  return (
    <div className="grid aspect-square grid-cols-3 grid-rows-3 gap-1.5 sm:aspect-[6/5]">
      {photos.slice(0, 6).map((p, i) => cell(p, i, i === 0 ? "col-span-2 row-span-2" : ""))}
    </div>
  );
}
