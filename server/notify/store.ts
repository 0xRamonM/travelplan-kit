// Deadlines, notifications, checklists and push subscriptions: storage only.
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db.js";
import { DEADLINE_KINDS, type AppNotification, type Checklist, type Deadline } from "../../shared/items.js";

const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/);

export const deadlineInputSchema = z.object({
  itemId: z.string().uuid(),
  kind: z.enum(DEADLINE_KINDS),
  dueLocal: localDateTime,
  dueTz: z.string().max(64).nullable().optional(),
  label: z.string().trim().max(120).nullable().optional(),
});
export type DeadlineInput = z.infer<typeof deadlineInputSchema>;

type DeadlineRow = typeof schema.deadlines.$inferSelect;

export function toDeadline(r: DeadlineRow): Deadline {
  return {
    id: r.id,
    itemId: r.itemId,
    kind: r.kind as Deadline["kind"],
    dueLocal: r.dueLocal,
    dueTz: r.dueTz,
    label: r.label,
    status: r.status as Deadline["status"],
    doneBy: r.doneBy,
    doneAt: r.doneAt?.toISOString() ?? null,
    source: r.source as Deadline["source"],
  };
}

export async function listDeadlines(): Promise<Deadline[]> {
  const rows = await db.select().from(schema.deadlines).orderBy(schema.deadlines.dueLocal);
  return rows.map(toDeadline);
}

export async function addDeadline(input: DeadlineInput, source: Deadline["source"]): Promise<Deadline> {
  const [row] = await db
    .insert(schema.deadlines)
    .values({ ...input, dueTz: input.dueTz ?? null, label: input.label || null, source })
    .returning();
  return toDeadline(row);
}

export async function setDeadlineStatus(id: string, status: "open" | "done", userId: string) {
  const [row] = await db
    .update(schema.deadlines)
    .set(status === "done" ? { status, doneBy: userId, doneAt: new Date() } : { status, doneBy: null, doneAt: null })
    .where(eq(schema.deadlines.id, id))
    .returning();
  return row ? toDeadline(row) : null;
}

export async function deleteDeadline(id: string) {
  const rows = await db.delete(schema.deadlines).where(eq(schema.deadlines.id, id)).returning({ id: schema.deadlines.id });
  return rows.length > 0;
}

/** Swap the email-sourced deadlines of an item for freshly extracted ones; manual ones stay. */
export async function replaceEmailDeadlines(itemId: string, list: Omit<DeadlineInput, "itemId">[]) {
  // A receipt or update that mentions no deadlines says nothing about the ones we have.
  if (!list.length) return;
  const old = await db.delete(schema.deadlines).where(and(eq(schema.deadlines.itemId, itemId), eq(schema.deadlines.source, "email"))).returning();
  await db.insert(schema.deadlines).values(
    list.map((d) => {
      // Something already paid or decided stays done when a later email repeats it.
      const was = old.find((o) => o.status === "done" && o.kind === d.kind && o.dueLocal.slice(0, 10) === d.dueLocal.slice(0, 10));
      return {
        ...d, itemId, dueTz: d.dueTz ?? null, label: d.label || null, source: "email",
        ...(was ? { id: was.id, status: was.status, doneBy: was.doneBy, doneAt: was.doneAt } : {}),
      };
    }),
  );
}

// ---- Notifications ----

type NotificationRow = typeof schema.notifications.$inferSelect;

function toNotification(r: NotificationRow): AppNotification {
  return {
    id: r.id,
    kind: r.kind as AppNotification["kind"],
    title: r.title,
    body: r.body,
    url: r.url,
    itemId: r.itemId,
    readAt: r.readAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

export async function listNotifications(userId: string): Promise<AppNotification[]> {
  const rows = await db
    .select()
    .from(schema.notifications)
    // The diary nudge is only a push: a missed evening shouldn't wait in the alerts.
    .where(and(eq(schema.notifications.userId, userId), ne(schema.notifications.kind, "diary")))
    .orderBy(desc(schema.notifications.createdAt))
    .limit(60);
  return rows.map(toNotification);
}

export async function markAllRead(userId: string) {
  await db
    .update(schema.notifications)
    .set({ readAt: new Date() })
    .where(and(eq(schema.notifications.userId, userId), isNull(schema.notifications.readAt)));
}

export type NewNotification = {
  key: string;
  kind: AppNotification["kind"];
  title: string;
  body: string;
  url?: string;
  itemId?: string | null;
};

/** Insert unless this person already got this key. Returns the row only when it's new. */
export async function createNotification(userId: string, n: NewNotification) {
  const [row] = await db
    .insert(schema.notifications)
    .values({ userId, key: n.key, kind: n.kind, title: n.title, body: n.body, url: n.url ?? "/#inbox", itemId: n.itemId ?? null })
    .onConflictDoNothing({ target: [schema.notifications.userId, schema.notifications.key] })
    .returning();
  return row ?? null;
}

export async function markPushed(id: string) {
  await db.update(schema.notifications).set({ pushedAt: new Date() }).where(eq(schema.notifications.id, id));
}

export async function sentKeys(userId: string, keys: string[]): Promise<Set<string>> {
  if (!keys.length) return new Set();
  const rows = await db
    .select({ key: schema.notifications.key })
    .from(schema.notifications)
    .where(and(eq(schema.notifications.userId, userId), inArray(schema.notifications.key, keys)));
  return new Set(rows.map((r) => r.key));
}

// ---- Checklists ----

type ChecklistRow = typeof schema.checklists.$inferSelect;

export function toChecklist(r: ChecklistRow): Checklist {
  return { id: r.id, country: r.country, arrivalLocal: r.arrivalLocal, itemId: r.itemId, steps: r.steps, done: r.done, summary: r.summary };
}

export async function listChecklists(): Promise<Checklist[]> {
  const rows = await db.select().from(schema.checklists).orderBy(schema.checklists.arrivalLocal);
  return rows.map(toChecklist);
}

export async function toggleChecklistStep(id: string, stepId: string, userId: string) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(schema.checklists).where(eq(schema.checklists.id, id)).for("update");
    if (!row || !row.steps.some((s) => s.id === stepId)) return null;
    const who = new Set(row.done[stepId] ?? []);
    if (who.has(userId)) who.delete(userId);
    else who.add(userId);
    const done = { ...row.done, [stepId]: [...who] };
    const [updated] = await tx.update(schema.checklists).set({ done }).where(eq(schema.checklists.id, id)).returning();
    return toChecklist(updated);
  });
}

/** Set a step done or not for several people at once. */
export async function markChecklistStep(id: string, stepId: string, userIds: string[], isDone: boolean) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(schema.checklists).where(eq(schema.checklists.id, id)).for("update");
    if (!row || !row.steps.some((s) => s.id === stepId)) return null;
    const who = new Set(row.done[stepId] ?? []);
    for (const u of userIds) {
      if (isDone) who.add(u);
      else who.delete(u);
    }
    const [updated] = await tx.update(schema.checklists).set({ done: { ...row.done, [stepId]: [...who] } }).where(eq(schema.checklists.id, id)).returning();
    return toChecklist(updated);
  });
}

// ---- Push subscriptions ----

export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2000),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
});

export async function savePushSubscription(userId: string, sub: z.infer<typeof pushSubscriptionSchema>, userAgent: string | null) {
  await db
    .insert(schema.pushSubscriptions)
    .values({ userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent })
    .onConflictDoUpdate({
      target: schema.pushSubscriptions.endpoint,
      set: { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent },
    });
}

/** Remove a device. With `userId`, only if it's that person's (the server passes none when the push service says it's gone). */
export async function deletePushSubscription(endpoint: string, userId?: string) {
  await db
    .delete(schema.pushSubscriptions)
    .where(and(eq(schema.pushSubscriptions.endpoint, endpoint), userId ? eq(schema.pushSubscriptions.userId, userId) : undefined));
}

export async function subscriptionsFor(userId: string) {
  return db.select().from(schema.pushSubscriptions).where(eq(schema.pushSubscriptions.userId, userId));
}

export async function touchSubscription(id: string) {
  await db.update(schema.pushSubscriptions).set({ lastSuccessAt: sql`now()` }).where(eq(schema.pushSubscriptions.id, id));
}
