import { TYPE_META, type Item, type User } from "../../shared/items.js";
import { addDays, datePart, nightsBetween, timePart, zonedToUtc } from "../../shared/time.js";

export function fmtDate(d: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }) {
  const [y, m, day] = d.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" });
}

export function fmtMoney(amount: number, currency: string, maxDigits = 0) {
  try {
    return new Intl.NumberFormat("en-GB", { style: "currency", currency, maximumFractionDigits: maxDigits }).format(amount);
  } catch {
    return `${amount.toFixed(maxDigits)} ${currency}`;
  }
}

/** Human summary of when an item happens, in each end's local time. */
export function whenText(it: Item): string {
  if (!it.startLocal) return "Not scheduled yet";
  const sd = datePart(it.startLocal)!;
  const ed = datePart(it.endLocal);
  if (it.allDay) {
    if (!ed || ed === sd) return fmtDate(sd);
    if (it.type === "hotel") {
      const n = nightsBetween(sd, ed);
      return `${fmtDate(sd)} → ${fmtDate(ed)} · ${n} night${n === 1 ? "" : "s"}`;
    }
    return `${fmtDate(sd)} → ${fmtDate(ed)}`;
  }
  const st = timePart(it.startLocal);
  const et = timePart(it.endLocal);
  // Name the place only when the two ends are in different zones (flights).
  const crossesZone = Boolean(it.endTz && it.startTz && it.endTz !== it.startTz);
  const startZone = crossesZone && st ? ` ${tzCity(it.startTz)}` : "";
  const endZone = crossesZone && et ? ` ${tzCity(it.endTz)}` : "";
  const startStr = `${fmtDate(sd)} · ${st ?? ""}${startZone}`;
  if (!it.endLocal) return startStr;
  if (ed === sd) return `${startStr} → ${et ?? ""}${endZone}`;
  return `${startStr} → ${fmtDate(ed!)} · ${et ?? ""}${endZone}`;
}

export function tzCity(tz: string | null | undefined) {
  return tz ? tz.split("/").pop()!.replace(/_/g, " ") : "";
}

/** Best time zone for a new plan on `date`: wherever the itinerary has us by then. */
export function guessTz(items: Item[] | undefined, date: string | null | undefined): string | undefined {
  if (!items || !date) return undefined;
  let best: { at: string; tz: string } | undefined;
  for (const it of items) {
    if (!it.startLocal || it.status === "cancelled") continue;
    const candidates: [string | null, string | null][] = [
      [it.startLocal, it.startTz],
      [it.endLocal, it.endTz ?? it.startTz],
    ];
    for (const [at, tz] of candidates) {
      if (at && tz && at.slice(0, 10) <= date && (!best || at > best.at)) best = { at, tz };
    }
  }
  return best?.tz;
}

export function durationText(it: Item): string | null {
  if (it.allDay || !it.startLocal || !it.endLocal || it.startLocal.length < 16 || it.endLocal.length < 16) return null;
  const mins = Math.round((zonedToUtc(it.endLocal, it.endTz ?? it.startTz) - zonedToUtc(it.startLocal, it.startTz)) / 60000);
  if (mins <= 0 || mins > 60 * 72) return null;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}

/**
 * FullCalendar event for an item. We give FullCalendar wall-clock strings with
 * no offset so every item shows at its own local time, wherever we are.
 */
export function toCalendarEvent(it: Item) {
  if (!it.startLocal) return null;
  const base = {
    id: it.id,
    title: `${TYPE_META[it.type].emoji} ${it.title}`,
    extendedProps: { item: it },
    classNames: [`ev-${it.type}`, `ev-${it.status}`],
  };
  if (it.allDay) {
    const sd = datePart(it.startLocal)!;
    const ed = datePart(it.endLocal) ?? sd;
    // All-day items, stays included, show through their last day (a stay
    // through its check-out day, so the overlap with the next one is visible).
    const endExclusive = addDays(ed, 1);
    return { ...base, start: sd, end: endExclusive, allDay: true };
  }
  const start = it.startLocal.length > 10 ? it.startLocal : `${it.startLocal}T09:00`;
  let end: string | undefined;
  if (it.endLocal) {
    const endFull = it.endLocal.length > 10 ? it.endLocal : `${it.endLocal}T23:59`;
    // A flight can "land before it leaves" in wall-clock terms across zones;
    // then draw it with its real duration from the departure time.
    if (endFull <= start) {
      const mins = Math.max(30, (zonedToUtc(endFull, it.endTz ?? it.startTz) - zonedToUtc(start, it.startTz)) / 60000);
      end = new Date(Date.parse(`${start}:00Z`) + mins * 60000).toISOString().slice(0, 16);
    } else {
      end = endFull;
    }
  }
  return { ...base, start, end, allDay: false };
}

export function userName(users: User[] | undefined, id: string | null | undefined) {
  if (!id) return null;
  return users?.find((u) => u.id === id)?.name ?? null;
}

const isApple = () => /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);

/**
 * Map links that hand off to the maps app, so they work offline with its
 * downloaded maps. On Apple devices maps.apple.com opens Apple Maps directly;
 * the Google link opens the Google Maps app if it's installed.
 */
export function mapsLinks(it: Item): { primary: string; google: string | null } | null {
  const q = it.address || it.locationName;
  if (!q) return null;
  const google = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
  if (isApple()) return { primary: `https://maps.apple.com/?q=${encodeURIComponent(q)}`, google };
  return { primary: google, google: null };
}

export const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
