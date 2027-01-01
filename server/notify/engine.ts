// The hourly tick: keeps entry checklists current, back-fills deadlines from
// older emails, and sends each person the reminders due for their local day
// once it's past 9:00 on their phone.
import { eq, gt, inArray } from "drizzle-orm";
import { db, schema } from "../db.js";
import { getTrip, listItems } from "../data.js";
import { type Checklist, type Deadline, type Item, type NotifyCategory, type Trip } from "../../shared/items.js";
import { addDays, nightsBetween, timePart } from "../../shared/time.js";
import { countryForRoute, countryForTz } from "../../shared/weeks.js";
import { deadlineAction, stepAction } from "../../shared/alerts.js";
import { entryNote, stepsFor } from "./entry.js";
import { createNotification, listChecklists, listDeadlines, type NewNotification } from "./store.js";
import { pushToUser } from "./push.js";
import { backfillEmailDeadlines, rereadIgnored } from "../inbound/inbox.js";
import { fillCities } from "../agent/cities.js";
import { diaryHasDay, writeDownWaiting } from "../diary.js";

const SEND_FROM_HOUR = 9;
const SEND_UNTIL_HOUR = 21;
const DIARY_FROM_HOUR = 20;
const DIARY_UNTIL_HOUR = 23;
// Made well ahead so an early approval has something to tick; the app shows them from ENTRY_SHOWN_DAYS.
const CHECKLIST_HORIZON_DAYS = 365;
const NOTE_HORIZON_DAYS = 30;
export const FALLBACK_TZ = process.env.DEFAULT_TZ || "UTC";

type Reminder = NewNotification & { category: NotifyCategory; urgent?: boolean };

export function localParts(now: Date, tz: string) {
  try {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
    const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
  } catch {
    return localParts(now, FALLBACK_TZ);
  }
}

/** The tightest reminder stage we're in: offsets [3,1,0] and 2 days left → 3. Null if not yet or past. */
export function stageFor(daysUntil: number, offsets: number[]): number | null {
  if (daysUntil < 0) return null;
  const fits = offsets.filter((o) => daysUntil <= o);
  return fits.length ? Math.min(...fits) : null;
}

const short = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const dayLabel = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
};
const when = (days: number, date: string) => (days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days (${dayLabel(date)})`);
/** "today", "tomorrow, 18:00" or "Tue 5 Jan": for "do this by …". */
const by = (days: number, date: string, time: string | null) => {
  const [y, m, d] = date.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
  return `${days === 0 ? "today" : days === 1 ? "tomorrow" : `${weekday} ${dayLabel(date)}`}${time ? `, ${time}` : ""}`;
};
/** "Booked on Booking.com with your account." so they know where to go. */
const bookedOn = (item: Item, userId: string, users: Map<string, string>) => {
  if (!item.bookingPlatform) return "";
  const owner = item.bookedBy === userId ? "your" : item.bookedBy && users.has(item.bookedBy) ? `${users.get(item.bookedBy)}'s` : null;
  return ` Booked on ${item.bookingPlatform}${owner ? ` with ${owner} account` : ""}.`;
};
const tzCity = (tz: string | null | undefined) => (tz ? tz.split("/").pop()!.replace(/_/g, " ") : "");

// ---- Arrivals and checklists ----

type Arrival = { code: string; date: string; departs: string; itemId: string };

/** Flights (or ferries) that land in a different country than they left, skipping home. */
export function arrivals(items: Item[], home: string | null): Arrival[] {
  const out: Arrival[] = [];
  for (const it of items) {
    if ((it.type !== "flight" && it.type !== "transport") || it.status === "cancelled" || !it.startLocal) continue;
    const from = countryForTz(it.startTz);
    let to = countryForTz(it.endTz ?? it.startTz);
    // A flight typed in by hand often has one zone for both ends, which looks domestic.
    if (!to || to.code === from?.code) to = countryForRoute(it.title) ?? to;
    if (!to || to.code === home || to.code === from?.code) continue;
    out.push({ code: to.code, date: (it.endLocal ?? it.startLocal).slice(0, 10), departs: it.startLocal.slice(0, 10), itemId: it.id });
  }
  return out;
}

const sameSteps = (a: Checklist["steps"], b: Checklist["steps"]) => {
  const flat = (steps: Checklist["steps"]) => JSON.stringify(steps.map((s) => [s.id, s.kind, s.label, s.url, s.note, s.opensOn]));
  return flat(a) === flat(b);
};

/** Bring the checklists in line with the flights and today's rules. Ticks survive a moved flight. */
export async function syncChecklists(trip: Trip, items: Item[], today: string) {
  const wanted = new Map(
    arrivals(items, trip.passport)
      .filter((a) => a.date >= today && nightsBetween(today, a.date) <= CHECKLIST_HORIZON_DAYS)
      .map((a) => [`entry:${a.code}:${a.date}`, a]),
  );
  const upcoming = await db.select().from(schema.checklists).where(gt(schema.checklists.arrivalLocal, addDays(today, -1)));
  const stale = upcoming.filter((c) => !wanted.has(c.key));
  for (const [key, a] of wanted) {
    const { name, steps } = stepsFor(a.code, a.date, trip.passport, a.departs);
    const values = { key, country: name, arrivalLocal: a.date, itemId: a.itemId, steps };
    let row = upcoming.find((c) => c.key === key);
    if (!row) {
      const moved = stale.findIndex((c) => c.key.startsWith(`entry:${a.code}:`));
      if (moved >= 0) row = stale.splice(moved, 1)[0];
    }
    if (!row) {
      await db.insert(schema.checklists).values(values).onConflictDoNothing({ target: schema.checklists.key });
    } else if (row.key !== key || row.itemId !== a.itemId || !sameSteps(row.steps, steps)) {
      await db.update(schema.checklists).set(values).where(eq(schema.checklists.id, row.id));
    }
  }
  // Whatever is left belongs to a flight that was deleted or cancelled.
  if (stale.length) await db.delete(schema.checklists).where(inArray(schema.checklists.id, stale.map((c) => c.id)));
}

/** One web check per tick keeps the run short. */
async function writeEntryNote(trip: Trip, travellers: number, today: string) {
  const rows = await db.select().from(schema.checklists).where(gt(schema.checklists.arrivalLocal, addDays(today, -1)));
  const needsNote = rows.find((c) => !c.summary && nightsBetween(today, c.arrivalLocal) <= NOTE_HORIZON_DAYS);
  if (!needsNote) return;
  const summary = await entryNote({ country: needsNote.country, arrivalDate: needsNote.arrivalLocal, steps: needsNote.steps, passport: trip.passport, travellers });
  if (summary) await db.update(schema.checklists).set({ summary, summaryAt: new Date() }).where(eq(schema.checklists.id, needsNote.id));
}

// ---- Reminders ----

function deadlineCopy(d: Deadline, item: Item, due: string): { title: string; body: string } {
  const name = short(item.title, 40);
  const label = d.label ? ` ${d.label}.` : "";
  const title = `${short(deadlineAction(d, name), 80)} by ${due}`;
  switch (d.kind) {
    case "free_cancellation":
      return { title, body: "After that, cancelling is no longer free." };
    case "payment_due":
      return { title, body: `The payment is still open.${label}` };
    case "deposit_due":
      return { title, body: d.label ? `${d.label}.` : "The deposit is still open." };
    case "auto_charge":
      return { title: `Card charged ${due}: ${name}`, body: `Make sure the card has enough on it.${label}` };
    default:
      return { title, body: d.label ? `For ${name}.` : "Open it to see what's needed." };
  }
}

function deadlineReminders(deadlines: Deadline[], items: Map<string, Item>, users: Map<string, string>, userId: string, today: string): Reminder[] {
  const out: Reminder[] = [];
  for (const d of deadlines) {
    const item = items.get(d.itemId);
    if (d.status !== "open" || !item || item.status === "cancelled") continue;
    const date = d.dueLocal.slice(0, 10);
    const days = nightsBetween(today, date);
    const stage = stageFor(days, [3, 1, 0]);
    if (stage == null) continue;
    const copy = deadlineCopy(d, item, by(days, date, timePart(d.dueLocal)));
    out.push({
      category: "deadlines",
      key: `deadline:${d.id}:${stage}`,
      kind: "deadlines",
      title: copy.title,
      body: `${copy.body}${bookedOn(item, userId, users)}`,
      url: "/#inbox",
      itemId: item.id,
    });
  }
  return out;
}

function checkinReminders(items: Item[], today: string): Reminder[] {
  const out: Reminder[] = [];
  for (const it of items) {
    if (it.type !== "flight" || it.status === "cancelled" || !it.startLocal) continue;
    if (nightsBetween(today, it.startLocal.slice(0, 10)) !== 1) continue;
    const time = timePart(it.startLocal);
    out.push({
      category: "checkin",
      key: `checkin:${it.id}:${it.startLocal}`,
      kind: "checkin",
      title: `Check in for ${short(it.title, 50)}`,
      body: `It leaves tomorrow${time ? ` at ${time}` : ""}${it.details.from ? ` from ${it.details.from}` : ""}. Online check-in${it.details.airline ? ` with ${it.details.airline}` : ""} should be open now.`,
      url: "/#calendar",
      itemId: it.id,
    });
  }
  return out;
}

/** Where we'll be on a night: the zone of the last thing that happened before it. */
function placeOn(items: Item[], night: string) {
  let best: { at: string; tz: string | null } | null = null;
  for (const it of items) {
    if (!it.startLocal || it.status === "cancelled") continue;
    for (const [at, tz] of [[it.startLocal, it.startTz], [it.endLocal, it.endTz ?? it.startTz]] as const) {
      if (at && at.slice(0, 10) <= night && (!best || at > best.at)) best = { at, tz };
    }
  }
  return tzCity(best?.tz) || "";
}

export function uncoveredNights(items: Item[], from: string, to: string): string[] {
  const nights: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const covered = items.some((it) => {
      if (!it.startLocal || it.status === "cancelled") return false;
      const s = it.startLocal.slice(0, 10);
      const e = (it.endLocal ?? it.startLocal).slice(0, 10);
      const sleepsThere = it.type === "hotel" || (it.type === "car" && /camper|motorhome|rv\b/i.test(`${it.title} ${JSON.stringify(it.details)}`));
      if (sleepsThere) return s <= d && d < e;
      // An overnight flight, train or ferry covers the night it departs.
      if (it.type === "flight" || it.type === "transport") return s <= d && e > d;
      return false;
    });
    if (!covered) nights.push(d);
  }
  return nights;
}

function gapReminders(items: Item[], tripStart: string, tripEnd: string | null, today: string): Reminder[] {
  // Nights only count once the travelling has started (the first dated booking).
  const firstBooked = items
    .filter((i) => i.startLocal && i.status !== "cancelled")
    .map((i) => i.startLocal!.slice(0, 10))
    .sort()[0];
  if (!firstBooked) return [];
  const from = [today, tripStart, firstBooked].sort().at(-1)!;
  let to = addDays(today, 7);
  if (tripEnd && tripEnd < to) to = addDays(tripEnd, -1);
  if (from > to || nightsBetween(today, from) > 7) return [];
  const gaps = uncoveredNights(items, from, to);
  // Consecutive nights become one reminder.
  const groups: string[][] = [];
  for (const n of gaps) {
    const last = groups[groups.length - 1];
    if (last && addDays(last[last.length - 1], 1) === n) last.push(n);
    else groups.push([n]);
  }
  return groups.flatMap((g) => {
    const first = g[0];
    const stage = stageFor(nightsBetween(today, first), [7, 1]);
    if (stage == null) return [];
    const place = placeOn(items, first);
    const ahead = nightsBetween(today, first);
    const start = ahead === 0 ? "tonight" : ahead === 1 ? "tomorrow" : `in ${ahead} days`;
    const range = g.length === 1 ? dayLabel(first) : `${dayLabel(first)}–${dayLabel(addDays(g[g.length - 1], 1))}`;
    return [
      {
        category: "gaps" as const,
        key: `gap:${first}:${stage}`,
        kind: "gaps" as const,
        title: `Book a place to stay${place ? ` in ${place}` : ""}: ${range}`,
        body: `Nothing is booked for ${g.length === 1 ? "this night" : `these ${g.length} nights`}, starting ${start}.`,
        url: "/#calendar",
      },
    ];
  });
}

// Without these you don't board, so in the last week they come every day until ticked.
const PERMIT_DAYS = [30, 14, 7, 6, 5, 4, 3, 2, 1, 0];

function entryReminders(checklists: Checklist[], items: Map<string, Item>, userId: string, local: { date: string; hour: number }): Reminder[] {
  const out: Reminder[] = [];
  for (const c of checklists) {
    // Everything has to be ready at check-in, so count to take-off, not landing.
    const departs = (c.itemId && items.get(c.itemId)?.startLocal) || c.arrivalLocal;
    const departDate = departs.slice(0, 10);
    const days = nightsBetween(local.date, departDate);
    if (days < 0) continue;
    const time = timePart(departs);
    if (days === 0 && time && Number(time.slice(0, 2)) <= local.hour) continue;
    for (const s of c.steps) {
      if ((c.done[s.id] ?? []).includes(userId)) continue;
      const opensIn = s.opensOn ? Math.max(0, nightsBetween(s.opensOn, departDate)) : 1;
      const offsets = s.kind === "arrival" ? [opensIn, ...[1, 0].filter((d) => d < opensIn)] : s.id === "check" ? [30, 7, 3, 1] : PERMIT_DAYS;
      const stage = stageFor(days, offsets);
      if (stage == null) continue;
      const fly = `You fly ${when(days, departDate)}${time && days <= 1 ? ` at ${time}` : ""}.`;
      const body =
        s.kind === "arrival"
          ? `${fly} The form is open now.`
          : s.id === "check"
            ? `${fly} Make sure you have what you need to enter.`
            : `${days <= 7 ? "You can't board without it. " : ""}${fly} Approval can take days. Tick it off once you have it.`;
      out.push({
        category: "entry",
        key: `entry:${c.id}:${c.arrivalLocal}:${s.id}:${stage}`,
        kind: "entry",
        title: stepAction(c.country, s),
        body,
        url: "/#inbox",
        itemId: c.itemId,
        urgent: s.kind === "visa" && days <= 7,
      });
    }
  }
  return out;
}

/** One quiet evening nudge, only for a day of the trip that nobody has added to. */
async function remindDiary(u: { id: string; notifyPrefs: Record<string, boolean> | null }, trip: Trip, items: Item[], local: { date: string; hour: number }) {
  if (local.hour < DIARY_FROM_HOUR || local.hour >= DIARY_UNTIL_HOUR || u.notifyPrefs?.diary === false) return false;
  if (local.date < trip.startDate || (trip.endDate && local.date > trip.endDate)) return false;
  if (await diaryHasDay(local.date)) return false;
  const place = placeOn(items, local.date);
  const copy = { title: `How was today${place ? ` in ${place}` : ""}?`, body: "Nobody has added to today's diary page yet. A photo and a few words are enough." };
  const row = await createNotification(u.id, { key: `diary:${local.date}`, kind: "diary", ...copy, url: "/#diary" });
  if (!row) return false;
  await pushToUser(u.id, { ...copy, url: "/#diary", tag: row.key }, row.id);
  return true;
}

// ---- The tick ----

export async function tick(now = new Date()) {
  const log: string[] = [];
  const [trip, items, deadlines, users] = await Promise.all([getTrip(), listItems(), listDeadlines(), db.select().from(schema.users)]);
  const today = localParts(now, users[0]?.tz || FALLBACK_TZ).date;
  await syncChecklists(trip, items, today);
  const checklists = await listChecklists();
  const byId = new Map(items.map((i) => [i.id, i]));
  const names = new Map(users.map((u) => [u.id, u.name]));

  for (const u of users) {
    const local = localParts(now, u.tz || FALLBACK_TZ);
    if (await remindDiary(u, trip, items, local)) log.push(`${u.name}: diary`);
    if (local.hour < SEND_FROM_HOUR || local.hour >= SEND_UNTIL_HOUR) continue;
    const reminders = [
      ...deadlineReminders(deadlines, byId, names, u.id, local.date),
      ...checkinReminders(items, local.date),
      ...gapReminders(items, trip.startDate, trip.endDate, local.date),
      ...entryReminders(checklists, byId, u.id, local),
    ].filter((r) => u.notifyPrefs?.[r.category] !== false);

    for (const r of reminders) {
      const row = await createNotification(u.id, r);
      if (!row) continue;
      const sent = await pushToUser(u.id, { title: r.title, body: r.body, url: r.url, tag: r.key }, row.id, r.urgent ? "high" : "normal");
      log.push(`${u.name}: ${r.key}${sent ? "" : " (no device)"}`);
    }
  }

  // Slow AI work goes last: if it runs into the time limit, the reminders are already out.
  await fillCities().catch((err) => console.error("naming the towns of stays failed", err instanceof Error ? err.message : err));
  const reread = await rereadIgnored(3).catch((err) => {
    console.error("re-reading emails failed", err instanceof Error ? err.message : err);
    return 0;
  });
  if (reread) log.push(`read ${reread} email(s) again`);
  await writeEntryNote(trip, users.length, today).catch((err) => console.error("entry note failed", err));
  const backfilled = await backfillEmailDeadlines(2).catch((err) => {
    console.error("deadline back-fill failed", err);
    return 0;
  });
  if (backfilled) log.push(`back-filled deadlines for ${backfilled} email(s)`);

  const written = await writeDownWaiting().catch((err) => {
    console.error("diary: catching up on voice notes failed", err instanceof Error ? err.message : err);
    return 0;
  });
  if (written) log.push(`wrote down ${written} voice note(s)`);
  return log;
}

export const _test = { deadlineReminders, checkinReminders, gapReminders, entryReminders };
