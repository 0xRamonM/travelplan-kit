import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { TYPE_META, type Item } from "../../shared/items.js";
import { addDays } from "../../shared/time.js";
import { countryForTz, tripWeeks, weekStartFor, type TripWeek } from "../../shared/weeks.js";
import { useBootstrap, useItems, useSaveItem } from "../lib/api.js";
import { fmtDate } from "../lib/format.js";
import { OFFLINE_HINT, useOnline } from "../lib/network.js";

import { ItemSheet } from "../components/ItemDetails.js";
import type { ItemDraft } from "../components/ItemForm.js";
import { Button, Empty, TYPE_BORDER, TYPE_STYLE, cx } from "../components/ui.js";

type WeekInfo = TripWeek & { countries: string[]; places: string[]; planned: number };

/** What the itinerary says about each week: countries, places, how busy. */
function describeWeeks(weeks: TripWeek[], items: Item[]): WeekInfo[] {
  return weeks.map((w) => {
    const countries = new Set<string>();
    const places = new Set<string>();
    let planned = 0;
    for (const it of items) {
      if (!it.startLocal || it.status === "cancelled") continue;
      const s = it.startLocal.slice(0, 10);
      const e = (it.endLocal ?? it.startLocal).slice(0, 10);
      if (e < w.start || s > w.end) continue;
      planned++;
      // A flight only tells us where we land.
      for (const tz of it.type === "flight" ? [it.endTz] : [it.startTz, it.endTz]) {
        const c = countryForTz(tz);
        if (c) countries.add(c.name);
      }
      if (it.locationName && (it.type === "hotel" || it.type === "activity" || it.type === "food")) places.add(it.locationName);
    }
    return { ...w, countries: [...countries], places: [...places].slice(0, 5), planned };
  });
}

function IdeaCard({ it, i, onOpen, weeks }: { it: Item; i: number; onOpen: () => void; weeks: TripWeek[] }) {
  const save = useSaveItem();
  const online = useOnline();
  return (
    <div
      className={cx("flex flex-col gap-2 rounded-3xl border-2 border-dashed bg-paper p-4 shadow-soft", TYPE_BORDER[it.type])}
      style={{ rotate: `${((i % 3) - 1) * 0.5}deg` }}
    >
      <button onClick={onOpen} className="flex items-center gap-2 text-left">
        <span className={cx("grid h-9 w-9 shrink-0 place-items-center rounded-2xl text-lg", TYPE_STYLE[it.type])}>
          {TYPE_META[it.type].emoji}
        </span>
        <span className="font-display text-lg font-semibold leading-tight">{it.title}</span>
      </button>
      {it.locationName && <div className="text-sm font-semibold text-ink-soft">📍 {it.locationName}</div>}
      {it.notes && <p className="line-clamp-3 text-sm text-ink-soft">{it.notes}</p>}
      <select
        value={it.ideaWeek ?? ""}
        onChange={(e) => save.mutate({ id: it.id, data: { ideaWeek: e.target.value || null } })}
        disabled={!online}
        title={online ? undefined : OFFLINE_HINT}
        className="mt-auto self-start rounded-full border border-line bg-white px-2.5 py-1 text-xs font-bold text-ink-soft outline-none"
        aria-label="Move to week"
      >
        <option value="">Anytime</option>
        {weeks.map((w) => (
          <option key={w.start} value={w.start}>
            Week {w.index} · {fmtDate(w.start, { day: "numeric", month: "short" })}
          </option>
        ))}
      </select>
    </div>
  );
}

export function IdeasPage() {
  const { data: boot } = useBootstrap();
  const { data: items } = useItems();
  const [selected, setSelected] = useState<Item | null>(null);
  const [draft, setDraft] = useState<ItemDraft | null>(null);
  const selectedLive = selected ? (items?.find((i) => i.id === selected.id) ?? null) : null;
  const trip = boot?.trip;
  const online = useOnline();

  const { weeks, byWeek, anytime } = useMemo(() => {
    if (!trip) return { weeks: [] as WeekInfo[], byWeek: new Map<string, Item[]>(), anytime: [] as Item[] };
    const all = items ?? [];
    const ideas = all.filter((i) => !i.startLocal);
    // Show the whole known trip: through the end date, the last plan or idea, or ~6 months.
    let through = trip.endDate ?? addDays(trip.startDate, 7 * 26 - 1);
    for (const it of all) {
      const last = (it.endLocal ?? it.startLocal ?? it.ideaWeek)?.slice(0, 10);
      if (last && last > through) through = last;
    }
    const weeks = describeWeeks(tripWeeks(trip.startDate, through), all);
    const byWeek = new Map<string, Item[]>();
    const anytime: Item[] = [];
    for (const idea of ideas) {
      const key = idea.ideaWeek ? weekStartFor(trip.startDate, idea.ideaWeek) : null;
      if (!key) anytime.push(idea);
      else byWeek.set(key, [...(byWeek.get(key) ?? []), idea]);
    }
    return { weeks, byWeek, anytime };
  }, [items, trip]);

  if (!trip) return null;
  const totalIdeas = (items ?? []).filter((i) => !i.startLocal).length;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="squiggle inline-block font-display text-2xl font-semibold">Ideas jar</h2>
          <p className="mt-1 text-sm text-ink-soft">Things we might do, filed by the week we'll be around. Give one a date to put it on the calendar.</p>
        </div>
        <Button needsNet onClick={() => setDraft({ type: "activity", status: "idea" })}>
          <Plus size={18} /> Idea
        </Button>
      </div>

      {totalIdeas === 0 && (
        <Empty emoji="🫙" title="The jar is empty">
          Drop in anything that sounds fun: a hot spring in Hokkaido, a dive day in Palawan, that bakery someone mentioned.
        </Empty>
      )}

      {anytime.length > 0 && (
        <section className="flex flex-col gap-3">
          <h3 className="font-display text-lg font-semibold">Anytime</h3>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {anytime.map((it, i) => (
              <IdeaCard key={it.id} it={it} i={i} weeks={weeks} onOpen={() => setSelected(it)} />
            ))}
          </div>
        </section>
      )}

      <section className="flex flex-col">
        {weeks.map((w) => {
          const ideas = byWeek.get(w.start) ?? [];
          return (
            <div key={w.start} className={cx("flex flex-col gap-3 border-t border-dashed border-line py-4", ideas.length === 0 && "py-2.5")}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="font-display text-base font-semibold">Week {w.index}</span>
                <span className="text-sm font-semibold text-ink-soft">
                  {fmtDate(w.start, { weekday: "short", day: "numeric", month: "short" })} – {fmtDate(w.end, { weekday: "short", day: "numeric", month: "short" })}
                </span>
                {w.countries.map((c) => (
                  <span key={c} className="rounded-full bg-coral-soft px-2.5 py-0.5 text-xs font-bold text-[#8f4e22]">
                    {c}
                  </span>
                ))}
                {w.places.length > 0 && <span className="text-xs text-ink-soft">{w.places.join(" · ")}</span>}
                {w.planned === 0 && w.countries.length === 0 && <span className="text-xs text-ink-faint">nothing planned yet</span>}
                <button
                  onClick={() => setDraft({ type: "activity", status: "idea", ideaWeek: w.start })}
                  disabled={!online}
                  title={online ? undefined : OFFLINE_HINT}
                  className="ml-auto rounded-full p-1.5 text-ink-faint hover:bg-white hover:text-coral"
                  aria-label={`Add idea to week ${w.index}`}
                >
                  <Plus size={16} />
                </button>
              </div>
              {ideas.length > 0 && (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {ideas.map((it, i) => (
                    <IdeaCard key={it.id} it={it} i={i} weeks={weeks} onOpen={() => setSelected(it)} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </section>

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
