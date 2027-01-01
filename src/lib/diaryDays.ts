// Which days the diary shows, and where we were on each.
import type { DiaryMedia, DiaryNote } from "../../shared/diary.js";
import type { Item } from "../../shared/items.js";
import { addDays } from "../../shared/time.js";
import { guessTz, tzCity } from "./format.js";

/** Today by the phone's own calendar: one minute past midnight is the new day. Yesterday can still be filled in. */
export function diaryToday(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The months the wall can show: from the first page or the trip's start to the trip's end, always including this one. */
export function wallMonths(days: string[], tripStart: string, tripEnd: string | null, today: string): { first: string; last: string } {
  const all = [...days, tripStart, today, ...(tripEnd ? [tripEnd] : [])].map((d) => d.slice(0, 7)).sort();
  return { first: all[0], last: all.at(-1)! };
}

/** Where we slept that night, or else the city of the last thing on the calendar. */
export function placeOn(items: Item[] | undefined, day: string): string | null {
  const stay = (items ?? []).find((i) => {
    if (i.type !== "hotel" || i.status === "cancelled" || i.status === "idea" || !i.startLocal || !i.locationName) return false;
    return i.startLocal.slice(0, 10) <= day && day < (i.endLocal ?? addDays(i.startLocal.slice(0, 10), 1)).slice(0, 10);
  });
  // "Hotel Name, Street, City" says too much for a stamp; the calendar's city will do.
  const name = stay?.locationName?.trim();
  if (name && name.length <= 20 && !/[\d,]/.test(name) && name !== stay?.title) return name;
  return tzCity(guessTz(items, day)) || null;
}

export type DiaryDay = { day: string; photos: DiaryMedia[]; voices: DiaryMedia[]; notes: DiaryNote[] };
export type Stretch = { kind: "day"; page: DiaryDay } | { kind: "empty"; days: string[] };

export function pagesOf(media: DiaryMedia[], notes: DiaryNote[]): Map<string, DiaryDay> {
  const pages = new Map<string, DiaryDay>();
  const page = (day: string) => {
    let p = pages.get(day);
    if (!p) pages.set(day, (p = { day, photos: [], voices: [], notes: [] }));
    return p;
  };
  for (const m of media) page(m.day)[m.kind === "photo" ? "photos" : "voices"].push(m);
  for (const n of notes) page(n.day).notes.push(n);
  return pages;
}

/** Newest first. Days of the trip with nothing yet are gathered into stretches, so they can still be filled in. */
export function stretches(pages: Map<string, DiaryDay>, tripStart: string, tripEnd: string | null, today: string): Stretch[] {
  const first = [...pages.keys(), tripStart].sort()[0];
  const last = [...pages.keys(), today].sort().at(-1)!;
  const out: Stretch[] = [];
  for (let d = last; d >= first; d = addDays(d, -1)) {
    const page = pages.get(d);
    if (page) out.push({ kind: "day", page });
    else if (d >= tripStart && d < today && (!tripEnd || d <= tripEnd)) {
      const prev = out.at(-1);
      if (prev?.kind === "empty") prev.days.unshift(d);
      else out.push({ kind: "empty", days: [d] });
    }
  }
  return out;
}
