import { useEffect, useRef, useState } from "react";
import { Camera, Mic, RotateCcw, Square, Trash2, X } from "lucide-react";
import { MAX_PHOTOS, MAX_TEXT, MAX_VOICES, MAX_VOICE_SECONDS, type DiaryMedia } from "../../../shared/diary.js";
import type { User } from "../../../shared/items.js";
import { addMedia, removeMedia, retryWriting, saveNote, saveWords, type Diary } from "../../lib/diary.js";
import { fmtDate } from "../../lib/format.js";
import { toJpeg } from "../../lib/images.js";
import { useOnline } from "../../lib/network.js";
import { canRecord, useRecorder } from "../../lib/recorder.js";
import { useSession } from "../../lib/session.js";
import { Button, Sheet, cx } from "../ui.js";
import { Photo } from "./Photo.js";
import { VoiceBar, clock } from "./VoiceBar.js";

const blank = { state: "ready", text: "", transcript: null, width: null, height: null, seconds: null, peaks: [] } as const;

async function photoFrom(file: File, day: string, userId: string) {
  // Smaller copies: sharp on any phone, and without the location a camera writes into the file
  const [big, small] = await Promise.all([toJpeg(file, 1800, 0.82), toJpeg(file, 360, 0.7)]);
  if (!big || !small) throw new Error("This phone can't read that photo. Try another one.");
  const size = await createImageBitmap(big);
  const media: DiaryMedia = { ...blank, peaks: [], id: crypto.randomUUID(), day, userId, kind: "photo", type: "image/jpeg", width: size.width, height: size.height, createdAt: new Date().toISOString() };
  size.close();
  await addMedia(media, big, small);
}

/** Add the chosen pictures to a day. Returns what to tell the person, if anything. */
export async function addPhotos(files: File[], day: string, userId: string, had: number): Promise<string | null> {
  const room = MAX_PHOTOS - had;
  let problem = files.length > room ? `Three photos each per day, so ${room === 1 ? "only the first one was" : `the first ${room} were`} added.` : null;
  // One after the other: big photos side by side can run a phone out of memory.
  for (const f of files.slice(0, room)) await photoFrom(f, day, userId).catch((err) => (problem = err instanceof Error ? err.message : "Couldn't add that photo"));
  return problem;
}

/** Deleting takes a second tap, in place. */
function DeleteButton({ onDelete, what, className }: { onDelete: () => void; what: string; className?: string }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const t = setTimeout(() => setSure(false), 3500);
    return () => clearTimeout(t);
  }, [sure]);
  return sure ? (
    <button onClick={onDelete} className={cx("rounded-full bg-danger px-3 py-1.5 text-sm font-bold text-card", className)}>
      Delete?
    </button>
  ) : (
    <button onClick={() => setSure(true)} aria-label={`Delete ${what}`} className={cx("grid h-9 w-9 place-items-center rounded-full text-ink-soft hover:bg-danger-soft hover:text-danger", className)}>
      <Trash2 size={17} />
    </button>
  );
}

/** A text box that grows with what's in it and saves by itself. */
function Words({ value, onSave, placeholder, label }: { value: string; onSave: (text: string) => void; placeholder: string; label: string }) {
  const [text, setText] = useState(value);
  const box = useRef<HTMLTextAreaElement>(null);
  const latest = useRef({ text, saved: value, onSave });
  latest.current.text = text;
  latest.current.onSave = onSave;
  const save = () => {
    const l = latest.current;
    if (l.text === l.saved) return;
    l.saved = l.text;
    l.onSave(l.text);
  };
  useEffect(() => {
    const t = setTimeout(save, 900);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && save();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      save();
    };
  }, []);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  return (
    <textarea
      ref={box}
      rows={2}
      value={text}
      maxLength={MAX_TEXT}
      aria-label={label}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      className="w-full resize-none overflow-hidden rounded-2xl border border-line bg-card px-4 py-3 text-[16px] leading-relaxed text-ink outline-none transition placeholder:text-ink-faint focus:border-coral focus:ring-4 focus:ring-coral/15"
    />
  );
}

function VoiceNote({ voice, color, waiting, transcribes }: { voice: DiaryMedia; color: string; waiting: boolean; transcribes: boolean }) {
  const [raw, setRaw] = useState(false);
  const busy = voice.state === "writing" || (voice.state === "waiting" && transcribes && !waiting);
  return (
    <div className="flex flex-col gap-3 rounded-3xl border border-line bg-cream/60 p-3">
      <div className="flex items-center gap-1">
        <VoiceBar voice={voice} color={color} className="min-w-0 flex-1" />
        <DeleteButton what="this recording" onDelete={() => void removeMedia(voice.id)} />
      </div>
      {voice.state === "ready" ? (
        <>
          <Words key={voice.id} value={voice.text} onSave={(t) => void saveWords(voice.id, t)} label="What you said" placeholder="Pip didn't hear any words in this one." />
          {voice.transcript && voice.transcript !== voice.text && (
            <div className="flex flex-col items-start gap-2 px-1">
              <button onClick={() => setRaw((r) => !r)} className="text-sm font-bold text-ink-soft underline decoration-line underline-offset-4 hover:text-ink">
                {raw ? "Hide the original" : "See it word for word"}
              </button>
              {raw && <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-soft select-text">{voice.transcript}</p>}
            </div>
          )}
        </>
      ) : (
        <div className="flex min-h-11 items-center gap-2.5 px-1 text-[15px] text-ink-soft">
          {busy ? (
            <>
              <span className="bob text-xl">🐦</span> Pip is writing this down…
            </>
          ) : voice.state === "failed" ? (
            <>
              <span className="flex-1">Couldn't write this down. The recording is safe.</span>
              <Button size="sm" variant="soft" needsNet onClick={() => void retryWriting(voice.id)}>
                <RotateCcw size={15} /> Try again
              </Button>
            </>
          ) : waiting ? (
            "Saved on this phone. Pip writes it down once you have signal."
          ) : (
            "The recording is saved. Turning voice into text isn't set up yet."
          )}
        </div>
      )}
    </div>
  );
}

export type EditorStart = "record" | null;

/** Your part of one day. Everything saves as you go. */
export function DayEditor({ day, today, diary, me, start, notice, onClose }: { day: string; today: string; diary: Diary; me: User; start: EditorStart; notice: string | null; onClose: () => void }) {
  const mine = diary.media.filter((m) => m.day === day && m.userId === me.id);
  const photos = mine.filter((m) => m.kind === "photo");
  const voices = mine.filter((m) => m.kind === "voice");
  const note = diary.notes.find((n) => n.day === day && n.userId === me.id)?.text ?? "";
  const online = useOnline();
  const { protected: kept } = useSession();
  const [adding, setAdding] = useState(0);
  const [problem, setProblem] = useState<string | null>(notice);
  const picker = useRef<HTMLInputElement>(null);

  const rec = useRecorder(({ blob, type, seconds, peaks }) => {
    const media: DiaryMedia = { ...blank, state: "waiting", id: crypto.randomUUID(), day, userId: me.id, kind: "voice", type, seconds, peaks, createdAt: new Date().toISOString() };
    void addMedia(media, blob, null);
  });
  const recording = rec.phase === "recording";
  // Opened from the microphone on the page: start right away.
  const { start: startRecording } = rec;
  const began = useRef(false);
  useEffect(() => {
    if (start !== "record" || began.current) return;
    began.current = true;
    void startRecording();
  }, [start, startRecording]);

  // Without Face ID nothing is kept on this device, so it can only be sent, not saved for later.
  const cantSave = !kept && !online;
  const left = MAX_VOICE_SECONDS - rec.seconds;
  return (
    <Sheet
      open
      onClose={onClose}
      title={
        <span className="flex items-baseline gap-2">
          {day === today ? "Today" : fmtDate(day, { weekday: "long", day: "numeric", month: "long" })}
          {day === today && <span className="font-sans text-sm font-semibold text-ink-soft">{fmtDate(day, { weekday: "long", day: "numeric", month: "long" })}</span>}
        </span>
      }
    >
      {cantSave ? (
        <p className="py-8 text-center text-ink-soft">You're offline, and this device has no Face ID set up, so it can't keep your entry safe until later. Connect to add to the diary.</p>
      ) : (
        <div className="flex flex-col gap-4 pt-1">
          <div className="grid grid-cols-3 gap-2">
            {photos.map((p) => (
              <div key={p.id} className="relative aspect-square overflow-hidden rounded-2xl">
                <Photo photo={p} className="h-full w-full" />
                <RemovePhoto onDelete={() => void removeMedia(p.id)} />
              </div>
            ))}
            {Array.from({ length: adding }, (_, i) => (
              <div key={`adding-${i}`} className="aspect-square animate-pulse rounded-2xl bg-line" />
            ))}
            {photos.length + adding < MAX_PHOTOS && (
              <button
                onClick={() => picker.current?.click()}
                className={cx(
                  "flex items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-ink-faint/60 font-bold text-ink-soft transition hover:border-coral hover:text-ink",
                  photos.length + adding === 0 ? "col-span-3 h-28" : "aspect-square flex-col text-sm",
                )}
              >
                <Camera size={24} />
                {photos.length + adding === 0 ? "Add photos" : "Add"}
              </button>
            )}
            <input
              ref={picker}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={async (e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = "";
                if (!files.length) return;
                setProblem(null);
                setAdding(Math.min(files.length, MAX_PHOTOS - photos.length));
                setProblem(await addPhotos(files, day, me.id, photos.length));
                setAdding(0);
              }}
            />
          </div>

          {voices.map((v) => (
            <VoiceNote key={v.id} voice={v} color={me.color} waiting={diary.isWaiting(v.id)} transcribes={diary.transcribes} />
          ))}

          {recording ? (
            <div className="flex flex-col items-center gap-3 rounded-3xl bg-coral-soft px-4 py-5">
              <div className="flex h-16 w-full items-center gap-[2px]" aria-hidden>
                {Array.from({ length: 48 }, (_, i) => rec.levels[rec.levels.length - 48 + i] ?? 0).map((v, i) => (
                  <span key={i} className="flex-1 rounded-full bg-coral" style={{ height: `${Math.min(100, 6 + v * 420)}%` }} />
                ))}
              </div>
              <div className="flex w-full items-center justify-between">
                <button onClick={() => rec.stop(true)} className="grid h-11 w-11 place-items-center rounded-full text-ink-soft hover:bg-card/60" aria-label="Throw this recording away">
                  <X size={20} />
                </button>
                <button onClick={() => rec.stop()} aria-label="Stop recording" className="grid h-16 w-16 place-items-center rounded-full bg-coral text-white shadow-soft transition active:scale-95">
                  <Square size={22} fill="currentColor" strokeWidth={0} />
                </button>
                <span className={cx("w-11 text-right font-display text-lg font-semibold tabular-nums", left <= 10 ? "text-danger" : "text-ink")} role="timer">
                  {left <= 10 ? `-${Math.ceil(left)}` : clock(rec.seconds)}
                </span>
              </div>
            </div>
          ) : (
            voices.length < MAX_VOICES &&
            canRecord() && (
              <button
                onClick={() => {
                  setProblem(null);
                  void rec.start();
                }}
                disabled={rec.phase === "starting"}
                className={cx(
                  "flex items-center justify-center gap-3 rounded-3xl font-display font-semibold transition active:scale-[0.98]",
                  voices.length ? "border-2 border-dashed border-ink-faint/60 py-3 text-base text-ink-soft hover:border-coral hover:text-ink" : "bg-coral-soft py-5 text-lg text-ink",
                )}
              >
                {voices.length === 0 && (
                  <span className="grid h-12 w-12 place-items-center rounded-full bg-coral text-white shadow-soft">
                    <Mic size={22} />
                  </span>
                )}
                {voices.length ? (
                  <>
                    <Mic size={18} /> Say something else
                  </>
                ) : (
                  "Tell Pip about it"
                )}
              </button>
            )
          )}

          {(problem || rec.error) && (
            <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-2.5 text-sm font-semibold text-danger">
              {problem || rec.error}
            </p>
          )}

          <Words key={day} value={note} onSave={(t) => void saveNote(day, t)} label="Write about this day" placeholder={voices.length ? "Anything to add?" : "Or write it yourself…"} />

          <Button onClick={onClose} disabled={recording} className="self-end">
            Done
          </Button>
        </div>
      )}
    </Sheet>
  );
}

function RemovePhoto({ onDelete }: { onDelete: () => void }) {
  const [sure, setSure] = useState(false);
  if (sure)
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[#17131a]/70 text-sm font-bold text-white">
        <button onClick={onDelete} className="rounded-full bg-white px-4 py-1.5 text-[#c2410c]">
          Delete
        </button>
        <button onClick={() => setSure(false)} className="px-3 py-1">
          Keep
        </button>
      </div>
    );
  return (
    <button onClick={() => setSure(true)} aria-label="Delete this photo" className="absolute top-0 right-0 grid h-11 w-11 place-items-center">
      <span className="grid h-7 w-7 place-items-center rounded-full bg-[#17131a]/60 text-white">
        <X size={15} />
      </span>
    </button>
  );
}
