import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ExternalLink, Loader2, MapPin, Plus, Sparkles, X } from "lucide-react";
import { TYPE_META, type Item } from "../../shared/items.js";
import { ANYWHERE, freeTime, IDEA_SLOTS, ideaPlaceKey, lastDay, placeKey, tripPlaces, type IdeaSlot, type Place, type Suggestion } from "../../shared/places.js";
import { useBootstrap, useDecideSuggestion, useGenerateIdeas, useIdeas, useItems, useMemories, useSaveItem, useSaveTrip } from "../lib/api.js";
import { fmtDate, webHref } from "../lib/format.js";
import { OFFLINE_HINT, useOnline } from "../lib/network.js";
import { ItemSheet } from "../components/ItemDetails.js";
import type { ItemDraft } from "../components/ItemForm.js";
import { Button, Empty, TYPE_STYLE, cx } from "../components/ui.js";

const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const shortDate = (d: string) => fmtDate(d, { day: "numeric", month: "short" });
const pill = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full px-3.5 text-sm font-bold transition active:scale-[0.97] disabled:opacity-40";

const slotLabel = (slot: IdeaSlot, work: boolean) =>
  ({ evening: work ? "After work" : "Evenings", day: work ? "For the weekend" : "For a free day", short: "Any time" })[slot];

/** A suggestion to keep or dismiss. Once decided it shrinks to a line with Undo. */
function SuggestionCard({ s, placeName, onDecide, busy }: { s: Suggestion; placeName: string; onDecide: (state: Suggestion["state"]) => void; busy: boolean }) {
  const online = useOnline();
  if (s.state !== "new") {
    return (
      <li className="flex min-h-11 items-center gap-2 rounded-2xl bg-paper/70 px-4 py-1.5 text-sm text-ink-soft">
        {s.state === "kept" ? <Check size={15} className="shrink-0 text-ok" /> : <X size={15} className="shrink-0" />}
        <span className="min-w-0 flex-1 truncate">
          {s.state === "kept" ? "Saved" : "Dismissed"}: {s.title}
        </span>
        <button onClick={() => onDecide("new")} disabled={busy || !online} className="min-h-9 px-2 font-bold hover:text-coral disabled:opacity-40">
          Undo
        </button>
      </li>
    );
  }
  const href = webHref(s.url);
  const maps = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.area ?? `${s.title}, ${placeName}`)}`;
  const facts = [s.duration, s.cost].filter(Boolean).join(" · ");
  return (
    <li className="flex flex-col gap-2 rounded-3xl border border-line bg-paper p-4 shadow-soft">
      <div className="flex items-start gap-2.5">
        <span className="text-xl leading-tight">{TYPE_META[s.type].emoji}</span>
        <div className="min-w-0">
          <h4 className="break-words font-display text-[17px] font-semibold leading-tight">{s.title}</h4>
          {facts && <div className="mt-0.5 text-xs font-bold text-ink-soft">{facts}</div>}
        </div>
      </div>
      <p className="text-[15px] leading-snug">{s.why}</p>
      {s.tip && <p className="text-sm text-ink-soft">💡 {s.tip}</p>}
      <div className="flex flex-wrap gap-x-4 text-sm font-bold text-ink-soft">
        <a href={maps} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 min-w-0 items-center gap-1 hover:text-coral">
          <MapPin size={14} className="shrink-0" /> <span className="truncate">{s.area ?? "Map"}</span>
        </a>
        {href && (
          <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-8 items-center gap-1 hover:text-coral">
            <ExternalLink size={14} /> Website
          </a>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => onDecide("dismissed")} disabled={busy || !online} className={cx(pill, "border border-line bg-card hover:bg-cream")}>
          No thanks
        </button>
        <button onClick={() => onDecide("kept")} disabled={busy || !online} className={cx(pill, "bg-coral text-white hover:brightness-105")}>
          <Check size={15} /> Keep
        </button>
      </div>
    </li>
  );
}

function SavedIdea({ it, places, onOpen }: { it: Item; places: Place[]; onOpen: () => void }) {
  const save = useSaveItem();
  const online = useOnline();
  const key = ideaPlaceKey(it, places);
  const known = places.find((p) => p.key === key);
  return (
    <li className="flex items-center gap-2.5 rounded-2xl border border-line bg-paper px-3 py-2">
      <button onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
        <span className={cx("grid h-9 w-9 shrink-0 place-items-center rounded-xl text-lg", TYPE_STYLE[it.type])}>{TYPE_META[it.type].emoji}</span>
        <span className="min-w-0">
          <span className="line-clamp-2 break-words text-[15px] font-semibold leading-snug">{it.title}</span>
          {(it.locationName || it.notes) && <span className="block truncate text-xs text-ink-soft">{it.locationName || it.notes}</span>}
        </span>
      </button>
      <select
        value={known?.name ?? ANYWHERE}
        onChange={(e) => save.mutate({ id: it.id, data: { ideaPlace: e.target.value, ideaWeek: null } })}
        disabled={!online}
        title={online ? "Move to another place" : OFFLINE_HINT}
        aria-label={`Move ${it.title} to another place`}
        className="h-9 w-28 shrink-0 truncate rounded-full border border-line bg-card px-2 text-xs font-bold text-ink-soft outline-none"
      >
        {places.map((p) => (
          <option key={p.key} value={p.name}>
            {p.name}
          </option>
        ))}
        <option value={ANYWHERE}>Anywhere</option>
      </select>
    </li>
  );
}

export function IdeasPage() {
  const { data: boot } = useBootstrap();
  const { data: items } = useItems();
  const { data: ideas } = useIdeas();
  const { data: memories } = useMemories();
  const generate = useGenerateIdeas();
  const decide = useDecideSuggestion();
  const saveTrip = useSaveTrip();
  const online = useOnline();
  const qc = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<ItemDraft | null>(null);
  // Suggestions decided since the page opened stay as a line, so a mis-tap can be undone.
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  const today = todayLocal();
  const trip = boot?.trip;

  // The server has just put town names on the stays: fetch them.
  const wasNaming = useRef(false);
  useEffect(() => {
    if (wasNaming.current && ideas && !ideas.naming) qc.invalidateQueries({ queryKey: ["items"] });
    wasNaming.current = !!ideas?.naming;
  }, [ideas, qc]);

  const places = useMemo(() => tripPlaces(items ?? []), [items]);
  const { byPlace, anywhere } = useMemo(() => {
    const byPlace = new Map<string, Item[]>();
    const anywhere: Item[] = [];
    for (const idea of (items ?? []).filter((i) => !i.startLocal && i.status !== "cancelled")) {
      const key = ideaPlaceKey(idea, places);
      if (key && places.some((p) => p.key === key)) byPlace.set(key, [...(byPlace.get(key) ?? []), idea]);
      else anywhere.push(idea);
    }
    return { byPlace, anywhere };
  }, [items, places]);

  if (!trip || !items) return null;

  const ahead = places.filter((p) => lastDay(p) > today);
  const past = places.filter((p) => lastDay(p) <= today && byPlace.has(p.key));
  const tabs = [...ahead, ...past];
  const here = tabs.find((p) => p.key === picked) ?? (picked === ANYWHERE ? undefined : tabs[0]);
  const isPast = !!here && past.includes(here);
  const row = ideas?.places.find((p) => p.key === here?.key);
  const running = row?.status === "running" || (generate.isPending && generate.variables === here?.key);
  const time = here && freeTime(here, today, trip.workWeekdays);
  const suggestions = (row?.suggestions ?? []).filter((s) => s.state === "new" || decided.has(s.id));
  const undecided = suggestions.filter((s) => s.state === "new").length;
  const saved = here ? (byPlace.get(here.key) ?? []) : anywhere;
  const problem = generate.error instanceof Error && generate.variables === here?.key ? generate.error.message : row?.status === "failed" ? row.error : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="squiggle inline-block font-display text-2xl font-semibold">Ideas</h2>
        <Button needsNet size="sm" variant="soft" onClick={() => setDraft({ type: "activity", status: "idea", ideaPlace: here?.name ?? ANYWHERE })}>
          <Plus size={16} /> Add
        </Button>
      </div>

      <div role="tablist" aria-label="Place" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">
        {tabs.map((p) => (
          <button
            key={p.key}
            role="tab"
            aria-selected={p === here}
            onClick={() => setPicked(p.key)}
            className={cx(
              "flex min-h-12 shrink-0 flex-col items-start justify-center rounded-2xl border px-3.5 py-1.5 text-left transition",
              p === here ? "border-ink bg-ink text-on-ink" : "border-line bg-card text-ink",
              past.includes(p) && p !== here && "opacity-60",
            )}
          >
            <span className="max-w-44 truncate text-[15px] font-bold leading-tight">{p.name}</span>
            <span className={cx("text-xs font-semibold", p === here ? "opacity-80" : "text-ink-soft")}>
              {shortDate(p.visits[0].from)}, {count(p.nights, "night")}
            </span>
          </button>
        ))}
        {(anywhere.length > 0 || !tabs.length) && (
          <button
            role="tab"
            aria-selected={!here}
            onClick={() => setPicked(ANYWHERE)}
            className={cx("min-h-12 shrink-0 rounded-2xl border px-3.5 text-[15px] font-bold", !here ? "border-ink bg-ink text-on-ink" : "border-line bg-card")}
          >
            Anywhere
          </button>
        )}
      </div>

      {here && time && !isPast && (
        <section className="flex flex-col gap-3 rounded-3xl bg-coral-soft/60 p-4">
          <div>
            <h3 className="font-display text-xl font-semibold leading-tight">{here.name}</h3>
            <p className="mt-0.5 text-sm font-semibold text-ink-soft">{here.visits.map((v) => `${shortDate(v.from)} to ${shortDate(v.to)}`).join(", and ")}</p>
            <p className="mt-1 text-[15px]">
              {trip.workWeekdays
                ? [time.workdays && count(time.workdays, "evening after work", "evenings after work"), time.freeDays && count(time.freeDays, "weekend day")].filter(Boolean).join(" and ")
                : count(time.freeDays, "free day")}
            </p>
          </div>
          <Button needsNet disabled={running} onClick={() => generate.mutate(here.key)} className="w-full sm:w-auto sm:self-start">
            {running ? <Loader2 size={18} className="animate-spin" /> : <Sparkles size={18} />}
            {running ? "Pip is looking…" : suggestions.length ? "Generate more ideas" : "Generate ideas"}
          </Button>
          {running && <p className="text-sm text-ink-soft">This takes a minute or three. You can leave this page and come back.</p>}
          {!running && problem && <p className="text-sm font-semibold text-danger">{problem}</p>}
          {!running && memories?.length === 0 && (
            <p className="text-sm text-ink-soft">Pip doesn't know your tastes yet. Tell Pip what you love and avoid, and the ideas get better.</p>
          )}
          <label className="flex min-h-8 items-center gap-2.5 text-sm font-semibold text-ink-soft">
            <input
              type="checkbox"
              checked={trip.workWeekdays}
              disabled={!online || saveTrip.isPending}
              onChange={(e) => saveTrip.mutate({ workWeekdays: e.target.checked })}
              className="h-4 w-4 accent-coral"
            />
            We work Monday to Friday
          </label>
        </section>
      )}

      {here && suggestions.length > 0 && (
        <section className="flex flex-col gap-4">
          <h3 className="font-display text-lg font-semibold">Pip's ideas{undecided ? ` (${undecided} to choose)` : ""}</h3>
          {IDEA_SLOTS.map((slot) => {
            const list = suggestions.filter((s) => s.slot === slot);
            if (!list.length) return null;
            return (
              <div key={slot} className="flex flex-col gap-2">
                <h4 className="text-sm font-bold text-ink-soft">{slotLabel(slot, trip.workWeekdays)}</h4>
                <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                  {list.map((s) => (
                    <SuggestionCard
                      key={s.id}
                      s={s}
                      placeName={here.name}
                      busy={decide.isPending}
                      onDecide={(state) => {
                        setDecided((d) => new Set(d).add(s.id));
                        decide.mutate({ key: here.key, id: s.id, state });
                      }}
                    />
                  ))}
                </ul>
              </div>
            );
          })}
        </section>
      )}

      {saved.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="font-display text-lg font-semibold">Saved ideas ({saved.length})</h3>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {saved.map((it) => (
              <SavedIdea key={it.id} it={it} places={places} onOpen={() => setSelected(it.id)} />
            ))}
          </ul>
          <p className="text-xs text-ink-soft">Open one and give it a date to put it on the calendar.</p>
        </section>
      )}

      {!saved.length && !suggestions.length && !running && (
        <Empty emoji="💡" title={here ? `No ideas for ${here.name} yet` : "No ideas yet"}>
          {here ? "Let Pip look for some, or add your own." : "Add a stay to the calendar and its town shows up here, ready for ideas."}
        </Empty>
      )}

      <ItemSheet
        item={selected ? (items.find((i) => i.id === selected) ?? null) : null}
        draft={draft}
        onClose={() => {
          setSelected(null);
          setDraft(null);
          if (draft?.ideaPlace && draft.ideaPlace !== ANYWHERE) setPicked(placeKey(draft.ideaPlace));
        }}
      />
    </div>
  );
}
