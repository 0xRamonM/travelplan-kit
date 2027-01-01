import { useMemo, useRef, useState } from "react";
import { Camera, ChevronLeft, ChevronRight, CloudUpload, LayoutGrid, Mic, Pencil, Plus, Rows3 } from "lucide-react";
import type { DiaryMedia } from "../../shared/diary.js";
import type { User } from "../../shared/items.js";
import { addDays, nightsBetween } from "../../shared/time.js";
import { useBootstrap, useItems } from "../lib/api.js";
import { tryAgain, useDiary, type Diary } from "../lib/diary.js";
import { diaryToday, pagesOf, placeOn, stretches, wallMonths, type DiaryDay } from "../lib/diaryDays.js";
import { fmtDate } from "../lib/format.js";
import { useOnline } from "../lib/network.js";
import { canRecord } from "../lib/recorder.js";
import { addPhotos, DayEditor, type EditorStart } from "../components/diary/DayEditor.js";
import { Collage, Photo } from "../components/diary/Photo.js";
import { Postmark } from "../components/diary/Postmark.js";
import { Viewer } from "../components/diary/Viewer.js";
import { VoiceBar } from "../components/diary/VoiceBar.js";
import { Avatar, cx } from "../components/ui.js";

type Editing = { day: string; start: EditorStart; notice: string | null };

/** One person's words and voice on a day. */
function Side({ user, page, diary }: { user: User; page: DiaryDay; diary: Diary }) {
  const voices = page.voices.filter((v) => v.userId === user.id);
  const note = page.notes.find((n) => n.userId === user.id)?.text;
  return (
    <section className="flex min-w-0 flex-1 flex-col gap-3" aria-label={user.name}>
      <div className="flex items-center gap-2">
        <Avatar name={user.name} color={user.color} size={28} />
        <span className="flex-1 font-display text-[17px] font-semibold">{user.name}</span>
      </div>
      {voices.map((v) => (
        <div key={v.id} className="flex flex-col gap-1.5">
          {v.text ? (
            <p className="whitespace-pre-wrap break-words text-[17px] leading-[1.65] select-text">{v.text}</p>
          ) : (
            v.state !== "ready" &&
            !diary.isWaiting(v.id) &&
            diary.transcribes &&
            v.state !== "failed" && (
              <p className="flex items-center gap-2 text-[15px] text-ink-soft">
                <span className="bob text-xl">🐦</span> Pip is writing this down…
              </p>
            )
          )}
          <VoiceBar voice={v} color={user.color} />
        </div>
      ))}
      {note && <p className="whitespace-pre-wrap break-words text-[17px] leading-[1.65] select-text">{note}</p>}
    </section>
  );
}

function DayPage({ page, place, tripDay, today, users, me, diary, onEdit, onView }: { page: DiaryDay; place: string | null; tripDay: number; today: string; users: User[]; me: User; diary: Diary; onEdit: () => void; onView: (photos: DiaryMedia[], i: number) => void }) {
  const { photos, voices, notes, day } = page;
  const wrote = users.filter((u) => voices.some((v) => v.userId === u.id) || notes.some((n) => n.userId === u.id));
  const added = wrote.some((u) => u.id === me.id) || photos.some((p) => p.userId === me.id);
  return (
    <article id={`day-${day}`} className="scroll-mt-4 rounded-[28px] bg-paper p-3 shadow-soft sm:p-4">
      <header className={cx("flex items-end justify-between gap-3 px-2 pt-1.5 pb-3", !photos.length && place && "min-h-24 items-center")}>
        <div className="min-w-0">
          <h3 className="font-display text-[22px] leading-tight font-semibold">{day === today ? "Today" : fmtDate(day, { weekday: "long", day: "numeric", month: "long" })}</h3>
          <p className="text-sm font-semibold text-ink-soft">{tripDay > 0 ? `Day ${tripDay}` : "Before the trip"}</p>
        </div>
        {added && (
          <button onClick={onEdit} aria-label="Edit your part" className={cx("-mr-1 grid h-11 w-11 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-cream hover:text-ink", !photos.length && place ? "ml-auto" : "self-center")}>
            <Pencil size={18} />
          </button>
        )}
        {!photos.length && place && <Postmark place={place} day={day} className="-my-1 h-24 w-24 shrink-0 rotate-6" />}
      </header>
      {photos.length > 0 && (
        <div className="relative">
          <Collage photos={photos} onOpen={(i) => onView(photos, i)} />
          {/* Stamped half over the photo, like a letter that has been through the post */}
          {place && <Postmark place={place} day={day} className="pointer-events-none absolute -right-1 -bottom-9 h-24 w-24 -rotate-12 sm:h-28 sm:w-28" />}
        </div>
      )}
      {wrote.length > 0 && (
        <div className={cx("flex flex-col gap-6 px-2 pb-2 md:flex-row md:gap-10", photos.length ? "pt-5" : "pt-1")}>
          {wrote.map((u) => (
            <Side key={u.id} user={u} page={page} diary={diary} />
          ))}
        </div>
      )}
      {(!added || !wrote.some((u) => u.id === me.id)) && (
        <button onClick={onEdit} className={cx("mx-2 mb-1 flex items-center gap-2 rounded-full py-2 font-bold text-ink-soft hover:text-ink", photos.length && !wrote.length ? "mt-3" : "mt-1")}>
          <Avatar name={me.name} color={me.color} size={28} /> {added ? "Add a few words" : "Add your side"}
        </button>
      )}
    </article>
  );
}

/** Days nobody wrote about, small and easy to fill in later. */
function EmptyDays({ days, onAdd }: { days: string[]; onAdd: (day: string) => void }) {
  return (
    <div className="flex flex-wrap gap-2 px-1">
      {days.map((d) => (
        <button
          key={d}
          id={`day-${d}`}
          onClick={() => onAdd(d)}
          aria-label={`Add ${fmtDate(d, { weekday: "long", day: "numeric", month: "long" })}`}
          className="group flex h-14 items-center gap-2.5 rounded-2xl border-2 border-dashed border-ink-faint/50 pr-4 pl-3 text-ink-soft transition hover:border-coral hover:text-ink"
        >
          <Plus size={16} className="text-ink-faint group-hover:text-coral" />
          <span className="text-left leading-tight">
            <span className="block font-display font-semibold">{fmtDate(d, { weekday: "short", day: "numeric" })}</span>
            <span className="block text-xs font-semibold">{fmtDate(d, { month: "short" })}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

function TodayCard({ name, hour, onRecord, onPhotos, onWrite }: { name: string; hour: number; onRecord: () => void; onPhotos: (files: File[]) => void; onWrite: () => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const big = "flex flex-1 items-center justify-center gap-2.5 rounded-2xl py-3.5 font-display text-[17px] font-semibold transition active:scale-[0.98]";
  return (
    <section className="flex flex-col gap-4 rounded-[28px] bg-coral-soft p-5">
      <h3 className="font-display text-2xl leading-tight font-semibold">
        {hour >= 17 ? "How was today" : "How's today going"}, {name}?
      </h3>
      <div className="flex gap-2.5">
        {canRecord() && (
          <button onClick={onRecord} className={cx(big, "bg-coral text-white shadow-soft")}>
            <Mic size={20} /> Talk
          </button>
        )}
        <button onClick={() => picker.current?.click()} className={cx(big, "bg-card text-ink shadow-soft")}>
          <Camera size={20} /> Photo
        </button>
        <button onClick={onWrite} aria-label="Write" className="grid w-14 shrink-0 place-items-center rounded-2xl bg-card text-ink shadow-soft transition active:scale-[0.98]">
          <Pencil size={19} />
        </button>
        <input
          ref={picker}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            if (files.length) onPhotos(files);
          }}
        />
      </div>
    </section>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The trip as a wall of photos, one month at a time. Gaps can be filled in. */
function Wall({ month, onMonth, pages, tripStart, tripEnd, plansEnd, today, users, onDay }: { month: string; onMonth: (month: string) => void; pages: Map<string, DiaryDay>; tripStart: string; tripEnd: string | null; plansEnd: string | null; today: string; users: User[]; onDay: (day: string, filled: boolean) => void }) {
  const { first, last } = wallMonths([...pages.keys()], tripStart, tripEnd ?? plansEnd, today);
  const m = month < first ? first : month > last ? last : month;
  const start = `${m}-01`;
  const days: string[] = [];
  for (let d = start; d.startsWith(m); d = addDays(d, 1)) days.push(d);
  const lead = (new Date(`${start}T00:00:00Z`).getUTCDay() + 6) % 7;
  const arrow = "grid h-11 w-11 shrink-0 place-items-center rounded-full bg-card text-ink shadow-soft transition hover:bg-cream active:scale-95 disabled:opacity-30 disabled:shadow-none";
  return (
    <section className="-mx-2 sm:mx-0">
      <div className="mb-4 flex items-center justify-between gap-3 px-2 sm:px-0">
        <button onClick={() => onMonth(addDays(start, -1).slice(0, 7))} disabled={m <= first} aria-label="Previous month" className={arrow}>
          <ChevronLeft size={22} />
        </button>
        <h3 aria-live="polite" className="text-center font-display text-2xl font-semibold">
          {fmtDate(start, { month: "long", year: "numeric" })}
        </h3>
        <button onClick={() => onMonth(addDays(days.at(-1)!, 1).slice(0, 7))} disabled={m >= last} aria-label="Next month" className={arrow}>
          <ChevronRight size={22} />
        </button>
      </div>
      <div className="mb-1.5 grid grid-cols-7 gap-1 text-center text-xs font-bold text-ink-faint sm:gap-2" aria-hidden>
        {WEEKDAYS.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1 sm:gap-2">
        {Array.from({ length: lead }, (_, i) => (
          <span key={`lead-${i}`} />
        ))}
        {days.map((d) => {
          const page = pages.get(d);
          const open = d <= today;
          const inTrip = d >= tripStart && (!tripEnd || d <= tripEnd);
          const label = fmtDate(d, { weekday: "long", day: "numeric", month: "long" });
          const n = Number(d.slice(8));
          if (page?.photos.length)
            return (
              <button key={d} onClick={() => onDay(d, true)} aria-label={label} className="relative aspect-[3/4] sm:aspect-square overflow-hidden rounded-lg sm:rounded-2xl">
                <Photo photo={page.photos[0]} small className="h-full w-full" />
                <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#17131a]/70 to-transparent px-1.5 pt-4 pb-0.5 text-left font-display text-[13px] font-semibold text-white sm:px-2.5 sm:pb-1.5 sm:text-base">{n}</span>
              </button>
            );
          if (page) {
            const who = users.filter((u) => page.voices.some((v) => v.userId === u.id) || page.notes.some((x) => x.userId === u.id));
            return (
              <button key={d} onClick={() => onDay(d, true)} aria-label={label} className="relative flex aspect-[3/4] sm:aspect-square flex-col justify-center gap-[3px] rounded-lg bg-card px-1.5 pb-3 shadow-soft sm:gap-1.5 sm:rounded-2xl sm:px-3">
                {/* Lines of writing in each person's colour */}
                {[88, 64, 76].map((w, i) => (
                  <span key={i} className="h-[3px] rounded-full sm:h-1.5" style={{ width: `${w}%`, background: who[i % who.length]?.color }} />
                ))}
                <span className="absolute bottom-0.5 left-1.5 font-display text-[13px] font-semibold text-ink-soft sm:bottom-1.5 sm:left-2.5 sm:text-base">{n}</span>
              </button>
            );
          }
          return open ? (
            <button
              key={d}
              onClick={() => onDay(d, false)}
              aria-label={`Add ${label}`}
              className={cx(
                "grid aspect-[3/4] sm:aspect-square place-items-center rounded-lg font-display text-[15px] font-semibold text-ink-soft transition hover:border-coral hover:text-ink sm:rounded-2xl sm:text-lg",
                inTrip && "border-2 border-dashed border-ink-faint/50",
                d === today && "border-2 border-solid border-coral text-ink",
              )}
            >
              {n}
            </button>
          ) : (
            <span key={d} className="grid aspect-[3/4] sm:aspect-square place-items-center font-display text-[15px] text-ink-faint sm:text-lg">
              {n}
            </span>
          );
        })}
      </div>
    </section>
  );
}

export function DiaryPage() {
  const { data: boot } = useBootstrap();
  const { data: items } = useItems();
  const diary = useDiary(boot?.me.id);
  const online = useOnline();
  const [view, setView] = useState<"days" | "wall">("days");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [viewing, setViewing] = useState<{ photos: DiaryMedia[]; i: number } | null>(null);
  const today = diaryToday();
  const [month, setMonth] = useState(() => diaryToday().slice(0, 7));
  const pages = useMemo(() => pagesOf(diary.media, diary.notes), [diary.media, diary.notes]);
  if (!boot) return null;
  const { trip, users, me } = boot;
  // An open-ended trip reaches as far as what's on the calendar.
  const plansEnd = (items ?? []).flatMap((i) => (i.status !== "cancelled" && (i.endLocal ?? i.startLocal)?.slice(0, 10)) || []).sort().at(-1) ?? null;

  const edit = (day: string, start: EditorStart = null, notice: string | null = null) => setEditing({ day, start, notice });
  const list = stretches(pages, trip.startDate, trip.endDate, today);
  const mineToday = diary.media.some((m) => m.day === today && m.userId === me.id) || diary.notes.some((n) => n.day === today && n.userId === me.id);
  const openDay = (day: string, filled: boolean) => {
    if (!filled) return edit(day);
    setView("days");
    // After the pages are back on screen
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(`day-${day}`)?.scrollIntoView({ block: "start" })));
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="squiggle inline-block font-display text-2xl font-semibold">Diary</h2>
        <div className="flex rounded-full bg-card p-1 shadow-soft" role="group" aria-label="View">
          {(
            [
              ["days", Rows3, "Days"],
              ["wall", LayoutGrid, "Wall"],
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              key={id}
              onClick={() => setView(id)}
              aria-pressed={view === id}
              className={cx("flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-bold transition", view === id ? "bg-ink text-on-ink" : "text-ink-soft hover:text-ink")}
            >
              <Icon size={16} /> {label}
            </button>
          ))}
        </div>
      </div>

      {diary.waiting > 0 && (diary.error || !online) && (
        <div className={cx("flex items-center gap-3 rounded-2xl px-4 py-3 text-sm font-semibold", diary.error ? "bg-danger-soft text-danger" : "bg-card text-ink-soft shadow-soft")}>
          <CloudUpload size={18} className="shrink-0" />
          <span className="flex-1">{diary.error ? `Something couldn't be sent: ${diary.error}.` : "Saved on this phone. It uploads when you have signal."}</span>
          {diary.error && (
            <button onClick={tryAgain} className="font-bold underline underline-offset-4">
              Try again
            </button>
          )}
        </div>
      )}

      {view === "wall" ? (
        <Wall month={month} onMonth={setMonth} pages={pages} tripStart={trip.startDate} tripEnd={trip.endDate} plansEnd={plansEnd} today={today} users={users} onDay={openDay} />
      ) : (
        <div className="flex flex-col gap-5">
          {!mineToday && diary.loaded && (
            <TodayCard
              name={me.name}
              hour={new Date().getHours()}
              onRecord={() => edit(today, "record")}
              onWrite={() => edit(today)}
              onPhotos={async (files) => edit(today, null, await addPhotos(files, today, me.id, 0))}
            />
          )}
          {list.map((s) =>
            s.kind === "day" ? (
              <DayPage
                key={s.page.day}
                page={s.page}
                place={placeOn(items, s.page.day)}
                tripDay={nightsBetween(trip.startDate, s.page.day) + 1}
                today={today}
                users={users}
                me={me}
                diary={diary}
                onEdit={() => edit(s.page.day)}
                onView={(photos, i) => setViewing({ photos, i })}
              />
            ) : (
              <EmptyDays key={s.days[0]} days={s.days} onAdd={edit} />
            ),
          )}
        </div>
      )}

      {editing && <DayEditor key={editing.day} {...editing} today={today} diary={diary} me={me} onClose={() => setEditing(null)} />}
      {viewing && <Viewer photos={viewing.photos} start={viewing.i} users={users} onClose={() => setViewing(null)} />}
    </div>
  );
}
