import { useEffect, useMemo, useRef, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interactionPlugin from "@fullcalendar/interaction";
import type { EventContentArg, EventDropArg } from "@fullcalendar/core";
import type { EventResizeDoneArg } from "@fullcalendar/interaction";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { TYPE_META, type Item } from "../../shared/items.js";
import { timePart } from "../../shared/time.js";
import { useBootstrap, useItems, useSaveItem } from "../lib/api.js";
import { fmtDate, guessTz, toCalendarEvent, whenText } from "../lib/format.js";
import { ItemFacts, ItemSheet } from "../components/ItemDetails.js";
import type { ItemDraft } from "../components/ItemForm.js";
import { Button, Sheet, TYPE_STYLE, cx } from "../components/ui.js";
import { DocumentsCard } from "../components/DocumentsCard.js";
import { ForwardAddress } from "../components/ForwardAddress.js";
import { OFFLINE_HINT, useOnline } from "../lib/network.js";


/** Items that touch a given day (for the phone day sheet). */
function itemsOn(items: Item[] | undefined, day: string) {
  return (items ?? []).filter((it) => {
    if (!it.startLocal) return false;
    const s = it.startLocal.slice(0, 10);
    const e = (it.endLocal ?? it.startLocal).slice(0, 10);
    return s <= day && day <= e;
  });
}

type ViewName = "dayGridMonth" | "timeGridWeek" | "listMonth";
const VIEWS: { id: ViewName; label: string }[] = [
  { id: "dayGridMonth", label: "Month" },
  { id: "timeGridWeek", label: "Week" },
  { id: "listMonth", label: "List" },
];

function useNarrow() {
  const query = "(max-width: 639px)";
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}

const canHover = () => typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;

/** Shift a wall-clock string by a FullCalendar delta. */
function shiftLocal(local: string | null, days: number, ms: number): string | null {
  if (!local) return local;
  const isDate = local.length === 10;
  const base = Date.parse(isDate ? `${local}T00:00:00Z` : `${local}:00Z`);
  const out = new Date(base + days * 86400000 + ms).toISOString();
  return isDate ? out.slice(0, 10) : out.slice(0, 16);
}

function EventPill({ arg, narrow }: { arg: EventContentArg; narrow: boolean }) {
  const it = arg.event.extendedProps.item as Item;
  const { start, end } = arg.event;
  const multiDay = Boolean(start && end && end.getTime() - start.getTime() > 86400000);
  if (narrow && arg.view.type === "dayGridMonth" && !multiDay) {
    // Phones: a little sticker per plan; tap the day to see them all.
    return (
      <div className={cx("mx-auto grid h-5 w-full place-items-center rounded-md text-[11px]", TYPE_STYLE[it.type], it.status === "idea" && "opacity-60")}>
        {TYPE_META[it.type].emoji}
      </div>
    );
  }
  const time = !it.allDay && !narrow && arg.view.type === "dayGridMonth" ? timePart(it.startLocal) : null;
  const inList = arg.view.type.startsWith("list");
  if (inList) {
    return (
      <span className={cx("inline-flex items-center gap-1.5 font-semibold", it.status === "cancelled" && "line-through opacity-60")}>
        <span className={cx("rounded-full px-2 py-0.5 text-xs", TYPE_STYLE[it.type])}>{TYPE_META[it.type].emoji}</span>
        {it.title}
        {it.status === "idea" && <span className="text-xs font-bold text-ink-faint">idea</span>}
        {it.status === "booked" && <span className="text-xs font-bold text-ok">✓</span>}
      </span>
    );
  }
  return (
    <div
      className={cx(
        "flex h-full w-full min-w-0 items-start gap-1 overflow-hidden rounded-[10px] px-1.5 py-[3px] text-[12px] font-bold leading-tight",
        TYPE_STYLE[it.type],
        it.status === "idea" && "border border-dashed border-current/40 bg-card/70",
        it.status === "cancelled" && "line-through opacity-50",
      )}
    >
      <span className="shrink-0">{TYPE_META[it.type].emoji}</span>
      {time && <span className="shrink-0 opacity-70">{time}</span>}
      <span className="truncate">{it.title}</span>
      {it.status === "booked" && <span className="ml-auto shrink-0 opacity-60">✓</span>}
    </div>
  );
}

export function CalendarPage() {
  const { data: boot } = useBootstrap();
  const { data: items } = useItems();
  const save = useSaveItem();
  const calRef = useRef<FullCalendar>(null);
  const [title, setTitle] = useState("");
  const [view, setView] = useState<ViewName>("dayGridMonth");
  const [hover, setHover] = useState<{ item: Item; x: number; y: number; above: boolean } | null>(null);
  const [selected, setSelected] = useState<Item | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const narrow = useNarrow();
  const online = useOnline();
  const [draft, setDraftRaw] = useState<ItemDraft | null>(null);
  const setDraft = (d: ItemDraft | null) => {
    const tz = d ? guessTz(items, d.startLocal?.slice(0, 10)) : undefined;
    setDraftRaw(d && tz ? { startTz: tz, endTz: tz, ...d } : d);
  };

  const events = useMemo(() => (items ?? []).map(toCalendarEvent).filter((e) => e !== null), [items]);
  // Keep an open item fresh after edits (including ones Pip makes).
  const selectedLive = selected ? (items?.find((i) => i.id === selected.id) ?? null) : null;

  const trip = boot?.trip;
  const initialDate = useMemo(() => {
    if (!trip) return undefined;
    const today = new Date().toISOString().slice(0, 10);
    return today >= trip.startDate && (!trip.endDate || today <= trip.endDate) ? today : trip.startDate;
  }, [trip]);

  useEffect(() => {
    const hide = () => setHover(null);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, []);

  const api = () => calRef.current?.getApi();

  // FullCalendar only watches the window; redraw when the sidebar changes our width.
  const wrapRef = useRef<HTMLDivElement>(null);
  const [weekHeight, setWeekHeight] = useState(700);
  useEffect(() => {
    const fit = () => {
      const top = wrapRef.current?.getBoundingClientRect().top ?? 200;
      // Leave room for the phone tab bar / bottom margin.
      setWeekHeight(Math.max(480, window.innerHeight - Math.max(top, 0) - (window.innerWidth < 640 ? 90 : 24)));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [view, trip]);

  // Open the week at the start of the day, once the screen-high box is in place.
  useEffect(() => {
    if (view !== "timeGridWeek") return;
    const id = requestAnimationFrame(() => calRef.current?.getApi().scrollToTime("07:00:00"));
    return () => cancelAnimationFrame(id);
  }, [view, weekHeight]);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => calRef.current?.getApi().updateSize());
    ro.observe(el);
    return () => ro.disconnect();
  }, [trip]);

  function onMove(info: EventDropArg | EventResizeDoneArg) {
    const it = info.event.extendedProps.item as Item;
    const startDelta = "delta" in info ? info.delta : { days: 0, milliseconds: 0, months: 0, years: 0 };
    const endDelta = "endDelta" in info ? info.endDelta : startDelta;
    const startLocal = shiftLocal(it.startLocal, startDelta.days, startDelta.milliseconds);
    const endLocal = shiftLocal(it.endLocal, endDelta.days, endDelta.milliseconds);
    save.mutate(
      { id: it.id, data: { startLocal, endLocal } },
      { onError: () => info.revert() },
    );
  }

  if (!trip) return null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-1">
          <button className="rounded-full p-2 hover:bg-card" onClick={() => api()?.prev()} aria-label="Previous">
            <ChevronLeft size={20} />
          </button>
          <button className="rounded-full p-2 hover:bg-card" onClick={() => api()?.next()} aria-label="Next">
            <ChevronRight size={20} />
          </button>
          <h2 className="ml-1 whitespace-nowrap font-display text-2xl font-semibold">{title}</h2>
        </div>
        <div className="flex items-center justify-between gap-1 sm:justify-end sm:gap-2">
          <div className="flex items-center">
            <Button variant="ghost" size="sm" onClick={() => api()?.gotoDate(trip.startDate)}>
              Start
            </Button>
            <Button variant="ghost" size="sm" onClick={() => api()?.today()}>
              Today
            </Button>
          </div>
          <div className="flex rounded-full border border-line bg-card p-0.5 shadow-soft">
            {VIEWS.map((v) => (
              <button
                key={v.id}
                onClick={() => {
                  setView(v.id);
                  api()?.changeView(v.id);
                }}
                className={cx(
                  "rounded-full px-3 py-1 text-sm font-bold transition",
                  view === v.id ? "bg-ink text-on-ink" : "text-ink-soft hover:text-ink",
                )}
              >
                {v.label}
              </button>
            ))}
          </div>
          <span className="hidden sm:block">
            <Button needsNet size="sm" onClick={() => setDraft({ startLocal: trip.startDate })}>
              <Plus size={16} /> Add
            </Button>
          </span>
        </div>
      </div>

      <div ref={wrapRef} className="rounded-[24px] bg-paper/80 p-1.5 shadow-soft sm:p-2">
        <FullCalendar
          ref={calRef}
          plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
          initialView={view}
          initialDate={initialDate}
          headerToolbar={false}
          firstDay={1}
          // Week view scrolls inside a screen-high box (opening at 7:00); the others grow with content.
          height={view === "timeGridWeek" ? weekHeight : "auto"}
          scrollTime="07:00:00"
          scrollTimeReset={false}
          dayMaxEvents={narrow ? 4 : 8}
          fixedWeekCount={false}
          nowIndicator
          editable={!narrow && online}
          selectable={canHover() && online}
          longPressDelay={400}
          timeZone="local"
          eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
          slotLabelFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
          events={events}
          eventContent={(arg) => <EventPill arg={arg} narrow={narrow} />}
          datesSet={(arg) => {
            setTitle(arg.view.title);
            setHover(null);
          }}
          dayCellClassNames={(arg) => {
            const d = arg.date;
            const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
            return iso >= trip.startDate && (!trip.endDate || iso <= trip.endDate) ? ["trip-day"] : [];
          }}
          eventMouseEnter={(arg) => {
            if (!canHover()) return;
            const r = arg.el.getBoundingClientRect();
            const above = r.bottom + 280 > window.innerHeight;
            setHover({
              item: arg.event.extendedProps.item as Item,
              x: Math.min(Math.max(12, r.left), window.innerWidth - 332),
              y: above ? r.top - 8 : r.bottom + 8,
              above,
            });
          }}
          eventMouseLeave={() => setHover(null)}
          eventClick={(arg) => {
            arg.jsEvent.preventDefault();
            setHover(null);
            setSelected(arg.event.extendedProps.item as Item);
          }}
          dateClick={(arg) =>
            !online
              ? narrow && arg.allDay && setDay(arg.dateStr)
              : narrow && arg.allDay
              ? setDay(arg.dateStr)
              : setDraft({ startLocal: arg.allDay ? arg.dateStr : arg.dateStr.slice(0, 16) })
          }
          select={(arg) => {
            if (arg.allDay) {
              const end = new Date(arg.end.getTime() - 86400000);
              const endIso = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`;
              if (endIso !== arg.startStr) setDraft({ startLocal: arg.startStr, endLocal: endIso, allDay: true, type: "hotel" });
            } else {
              setDraft({ startLocal: arg.startStr.slice(0, 16), endLocal: arg.endStr.slice(0, 16) });
            }
          }}
          eventDrop={onMove}
          eventResize={onMove}
        />
      </div>

      <DocumentsCard className="sm:hidden" />
      <ForwardAddress className="mb-12 sm:hidden" />

      {hover && (
        <div
          className="pop-in pointer-events-none fixed z-40 w-[320px] rounded-3xl border border-line bg-paper p-4 shadow-pop"
          style={{ left: hover.x, top: hover.y, transform: hover.above ? "translateY(-100%)" : undefined }}
        >
          <div className="mb-2 font-display text-lg font-semibold leading-tight">{hover.item.title}</div>
          <ItemFacts item={hover.item} compact />
        </div>
      )}

      {/* Floating add button for phones */}
      <button
        onClick={() => setDraft({ startLocal: initialDate })}
        disabled={!online}
        title={online ? undefined : OFFLINE_HINT}
        className="fixed right-5 bottom-24 z-30 grid h-14 w-14 place-items-center rounded-full bg-coral text-white shadow-pop disabled:opacity-40 sm:hidden"
        aria-label="Add plan"
      >
        <Plus size={26} />
      </button>

      <Sheet open={Boolean(day)} onClose={() => setDay(null)} title={day ? fmtDate(day, { weekday: "long", day: "numeric", month: "long" }) : ""}>
        {day && (
          <div className="flex flex-col gap-2">
            {itemsOn(items, day).length === 0 && <p className="py-2 text-sm text-ink-soft">Nothing planned yet.</p>}
            {itemsOn(items, day).map((it) => (
              <button
                key={it.id}
                onClick={() => {
                  setDay(null);
                  setSelected(it);
                }}
                className="flex items-center gap-3 rounded-2xl border border-line bg-card p-3 text-left"
              >
                <span className={cx("grid h-10 w-10 shrink-0 place-items-center rounded-2xl text-lg", TYPE_STYLE[it.type])}>
                  {TYPE_META[it.type].emoji}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{it.title}</span>
                  <span className="block truncate text-xs text-ink-soft">{whenText(it)}</span>
                </span>
              </button>
            ))}
            <Button needsNet
              className="mt-2"
              onClick={() => {
                const d = day;
                setDay(null);
                setDraft({ startLocal: d });
              }}
            >
              <Plus size={18} /> Add a plan this day
            </Button>
          </div>
        )}
      </Sheet>

      <ItemSheet
        item={selectedLive}
        draft={draft}
        onClose={() => {
          setSelected(null);
          setDraft(null);
        }}
      />
    </div>
  );
}
