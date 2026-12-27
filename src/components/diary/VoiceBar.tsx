import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import type { DiaryMedia } from "../../../shared/diary.js";
import { useMediaUrl } from "../../lib/diary.js";
import { cx } from "../ui.js";

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// Only one voice at a time
let speaking: HTMLAudioElement | null = null;

/** Someone's voice: play it, and tap anywhere on the waveform to jump there. */
export function VoiceBar({ voice, color, className }: { voice: DiaryMedia; color: string; className?: string }) {
  const [wanted, setWanted] = useState(false);
  const url = useMediaUrl(voice.id, { when: wanted });
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const length = voice.seconds ?? 1;

  const play = () => {
    const a = audio.current;
    if (!a) return;
    if (speaking && speaking !== a) speaking.pause();
    speaking = a;
    void a.play().catch(() => setPlaying(false));
  };
  // The first tap fetches the recording, then plays it.
  useEffect(() => {
    if (url && wanted) play();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  // Smooth progress while it plays
  useEffect(() => {
    if (!playing) return;
    let frame = requestAnimationFrame(function step() {
      if (audio.current) setAt(audio.current.currentTime);
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const toggle = () => {
    if (playing) audio.current?.pause();
    else if (url) play();
    else setWanted(true);
  };
  const seek = (part: number) => {
    if (!audio.current || !url) return toggle();
    audio.current.currentTime = part * length;
    setAt(part * length);
    if (!playing) play();
  };
  const loading = wanted && url === undefined;
  const peaks = voice.peaks.length ? voice.peaks : Array<number>(48).fill(30);
  return (
    <div className={cx("flex items-center gap-3", className)}>
      <button
        onClick={toggle}
        aria-label={playing ? "Pause" : "Play"}
        className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-pastel-ink transition active:scale-95"
        style={{ background: color }}
      >
        {playing ? <Pause size={18} fill="currentColor" strokeWidth={0} /> : <Play size={18} fill="currentColor" strokeWidth={0} className={cx("ml-0.5", loading && "animate-pulse")} />}
      </button>
      <button
        aria-label="Jump to a moment"
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          seek(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)));
        }}
        className="flex h-11 min-w-0 flex-1 items-center gap-[2px]"
      >
        {peaks.map((p, i) => (
          <span
            key={i}
            className={cx("min-w-px flex-1 rounded-full", (i + 0.5) / peaks.length > at / length && "bg-ink/15")}
            style={{ height: `${Math.max(10, p * 0.8)}%`, ...((i + 0.5) / peaks.length <= at / length ? { background: color } : {}) }}
          />
        ))}
      </button>
      <span className="w-9 shrink-0 text-right text-sm font-bold tabular-nums text-ink-soft">{clock(playing || at ? at : length)}</span>
      {url === null && <span className="sr-only">Not on this device yet</span>}
      {url && (
        <audio
          ref={audio}
          src={url}
          preload="auto"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setAt(0);
          }}
        />
      )}
    </div>
  );
}
