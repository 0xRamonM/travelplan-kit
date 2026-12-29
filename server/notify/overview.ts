// What Pip can see of the reminder system: the entry checklists and what was really sent.
import { desc, eq } from "drizzle-orm";
import { db, schema } from "../db.js";
import { getTrip, listItems } from "../data.js";
import { nightsBetween } from "../../shared/time.js";
import { FALLBACK_TZ, localParts, syncChecklists } from "./engine.js";
import { pushConfigured } from "./push.js";
import { listChecklists, subscriptionsFor } from "./store.js";

/** Today where this person's phone is. */
export async function localToday(userId: string) {
  const me = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  return localParts(new Date(), me?.tz || FALLBACK_TZ).date;
}

export async function entryStatus(userId: string) {
  const [trip, items, users, today] = await Promise.all([getTrip(), listItems(), db.select().from(schema.users), localToday(userId)]);
  // A flight added a minute ago should already count.
  await syncChecklists(trip, items, today);
  const byId = new Map(items.map((i) => [i.id, i]));
  const checklists = (await listChecklists()).filter((c) => c.arrivalLocal >= today);
  return checklists.map((c) => {
    const flight = c.itemId ? byId.get(c.itemId) : undefined;
    const departs = flight?.startLocal ?? c.arrivalLocal;
    return {
      checklistId: c.id,
      country: c.country,
      flight: flight?.title,
      departs,
      daysUntilDeparture: nightsBetween(today, departs.slice(0, 10)),
      lands: c.arrivalLocal,
      webNote: c.summary ?? undefined,
      steps: c.steps.map((s) => {
        const done = new Set(c.done[s.id] ?? []);
        return {
          stepId: s.id,
          what: s.label,
          kind: s.kind === "visa" ? "needed before boarding" : "arrival card",
          link: s.url,
          note: s.note ?? undefined,
          opensOn: s.opensOn ?? undefined,
          doneBy: users.filter((u) => done.has(u.id)).map((u) => u.name),
          notDoneBy: users.filter((u) => !done.has(u.id)).map((u) => u.name),
        };
      }),
    };
  });
}

export async function sentReminders(userId: string) {
  const [me, rows, devices] = await Promise.all([
    db.query.users.findFirst({ where: eq(schema.users.id, userId) }),
    db.select().from(schema.notifications).where(eq(schema.notifications.userId, userId)).orderBy(desc(schema.notifications.createdAt)).limit(60),
    subscriptionsFor(userId),
  ]);
  return {
    phonesWithNotificationsOn: pushConfigured() ? devices.length : 0,
    turnedOffInSettings: Object.entries(me?.notifyPrefs ?? {}).filter(([, on]) => on === false).map(([k]) => k),
    note: "Lock-screen text never names the place or booking; title and body are what the app's Alerts tab shows.",
    reminders: rows.map((r) => ({ sentAt: r.createdAt.toISOString(), kind: r.kind, title: r.title, body: r.body, reachedAPhone: !!r.pushedAt, seenInApp: !!r.readAt })),
  };
}
