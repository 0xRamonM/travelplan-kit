// The places a trip stays in, worked out from the stays on the calendar. Ideas are filed by place.
import type { Item } from "./items.js";
import { addDays } from "./time.js";

/** Filed on purpose under no place. */
export const ANYWHERE = "-";

export type Visit = { from: string; to: string; stays: string[] };
export type Place = { key: string; name: string; visits: Visit[]; nights: number };
export type FreeTime = { nights: number; workdays: number; freeDays: number };

/** "Tokyo " and "tokyo" are one place; accents don't matter either. */
export const placeKey = (name: string) =>
  name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

const isCamper = (it: Item) => it.type === "car" && /camper|motorhome|\brv\b/i.test(`${it.title} ${JSON.stringify(it.details)}`);
export const isStay = (it: Item) => (it.type === "hotel" || isCamper(it)) && !!it.startLocal && it.status !== "cancelled" && it.status !== "idea";

/** The town from an address, until the "Town or city" field is filled in (see server/agent/cities.ts). */
function guessTown(it: Item): string {
  if (isCamper(it)) return it.title;
  const parts = (it.address ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  // "12 High St, Auckland 1011, New Zealand": the last part is the country, so look before it.
  for (const p of (parts.length > 2 ? parts.slice(1, -1) : parts.slice(1)).reverse()) {
    const town = p.replace(/\b[A-Z]{0,3}\s?\d[\dA-Z-]*\b/g, "").trim();
    if (town.length > 2) return town;
  }
  const loc = it.locationName?.split(",")[0].trim();
  return loc || it.title;
}

export const stayPlace = (it: Item) => it.details.city?.trim() || guessTown(it);

/** Every place with a stay, in the order we get there. Going back to a place adds a visit to it. */
export function tripPlaces(items: Item[]): Place[] {
  const places = new Map<string, Place>();
  const stays = items.filter(isStay).sort((a, b) => a.startLocal!.localeCompare(b.startLocal!));
  for (const it of stays) {
    const name = stayPlace(it);
    const key = placeKey(name);
    const from = it.startLocal!.slice(0, 10);
    const to = (it.endLocal ?? it.startLocal!).slice(0, 10);
    const place = places.get(key) ?? { key, name, visits: [], nights: 0 };
    const last = place.visits.at(-1);
    if (last && from <= last.to) {
      if (to > last.to) last.to = to;
      last.stays.push(it.title);
    } else place.visits.push({ from, to, stays: [it.title] });
    places.set(key, place);
  }
  for (const p of places.values()) p.nights = p.visits.reduce((n, v) => n + nightsOf(v).length, 0);
  return [...places.values()];
}

const nightsOf = (v: Visit) => {
  const out: string[] = [];
  for (let d = v.from; d < v.to; d = addDays(d, 1)) out.push(d);
  return out;
};
export const isWeekend = (date: string) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
export const lastDay = (p: Place) => p.visits.at(-1)!.to;

/** The days still ahead in a place. The last day is for leaving, so it doesn't count as free. */
export function daysAhead(p: Place, today: string): string[] {
  return p.visits.flatMap(nightsOf).filter((d) => d >= today);
}

export function freeTime(p: Place, today: string, work: boolean): FreeTime {
  const days = daysAhead(p, today);
  const freeDays = work ? days.filter(isWeekend).length : days.length;
  return { nights: days.length, workdays: days.length - freeDays, freeDays };
}

/** Which place an idea belongs to: the one it was filed under, else the one it mentions, else the one its old week was spent in. */
export function ideaPlaceKey(idea: Item, places: Place[]): string | null {
  if (idea.ideaPlace === ANYWHERE) return null;
  if (idea.ideaPlace) return placeKey(idea.ideaPlace);
  const where = ` ${placeKey(`${idea.locationName ?? ""} ${idea.address ?? ""}`).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const named = places.find((p) => where.includes(` ${p.key} `));
  if (named) return named.key;
  if (idea.ideaWeek) {
    const end = addDays(idea.ideaWeek, 6);
    const there = places.filter((p) => p.visits.some((v) => v.from <= end && v.to > idea.ideaWeek!));
    if (there.length === 1) return there[0].key;
  }
  return null;
}

// ---- Suggestions ----

export const IDEA_SLOTS = ["evening", "day", "short"] as const;
export type IdeaSlot = (typeof IDEA_SLOTS)[number];
export type Suggestion = {
  id: string;
  title: string;
  type: "activity" | "food";
  slot: IdeaSlot;
  why: string;
  tip: string | null;
  area: string | null;
  duration: string | null;
  cost: string | null;
  url: string | null;
  state: "new" | "kept" | "dismissed";
  itemId: string | null;
};
export type PlaceIdeas = {
  place: string;
  status: "running" | "ready" | "failed";
  error: string | null;
  suggestions: Suggestion[];
};
