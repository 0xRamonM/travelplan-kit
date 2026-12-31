// Inbound email pipeline (webhook → stored email → extraction → proposals)
// and the Inbox reads/writes behind the review UI.
import { desc, eq, ne, sql } from "drizzle-orm";
import { db, schema } from "../db.js";
import { createItem, listItems, listUsers, updateItem, type ItemInputParsed } from "../data.js";
import type { InboxEmail, Item } from "../../shared/items.js";
import { bareAddress, getReceivedEmail, listReceivedAttachments, type ReceivedEvent } from "./resend.js";
import { bookingOwner, extractBooking, toDeadlineInputs, toItemInput, type Extraction } from "./extract.js";
import { replaceEmailDeadlines } from "../notify/store.js";
import { applyResolves, checkResolves, openAlerts, undoResolution } from "./resolve.js";
import { canonicalAddress, checkAutoForward, gmailConfirmation, header } from "./forwarding.js";

type Row = typeof schema.inboundEmails.$inferSelect;
type Proposal = Row["proposals"][number];

export type ReceiveResult =
  | { ok: true; id: string; duplicate?: boolean }
  | { ok: true; id: string; duplicate?: boolean; notice: true }
  | { ok: false; reason: "unknown_sender" | "failed_auth" | "unknown_forwarder" };

/**
 * Who may forward bookings: each user's login email, plus extra addresses from
 * INBOUND_EXTRA_SENDERS as comma-separated `extra@address=login@address` pairs
 * (e.g. a personal Gmail that receives most bookings).
 */
async function sendersByEmail() {
  const users = await listUsers();
  const byEmail = new Map(users.map((u) => [canonicalAddress(u.email), u]));
  for (const pair of (process.env.INBOUND_EXTRA_SENDERS ?? "").split(",")) {
    const [extra, login] = pair.split("=").map((s) => s.trim().toLowerCase());
    const user = login ? byEmail.get(canonicalAddress(login)) : undefined;
    if (extra && user) byEmail.set(canonicalAddress(extra), user);
  }
  return byEmail;
}

/**
 * Store an `email.received` event when it's one of ours:
 * - forwarded by hand from a user's address, passing DKIM or DMARC (the From header alone is trivial to forge);
 * - auto-forwarded by a user's Gmail or Workspace filter (see forwarding.ts);
 * - Gmail's forwarding-address confirmation for a user, kept as a notice with the code.
 * Returns quickly; call `processEmail` afterwards for the slow extraction (not for notices).
 */
export async function receiveEmail(event: ReceivedEvent): Promise<ReceiveResult> {
  const existing = await db.query.inboundEmails.findFirst({
    where: eq(schema.inboundEmails.resendEmailId, event.email_id),
    columns: { id: true },
  });
  if (existing) return { ok: true, id: existing.id, duplicate: true };

  const byEmail = await sendersByEmail();
  // Auto-forwards keep the original From, so the full email (headers, auth) decides.
  const email = await getReceivedEmail(event.email_id);
  const direct = byEmail.get(canonicalAddress(bareAddress(email.from)));
  let user: NonNullable<typeof direct>;
  let from: string;
  let notice: string | null = null;
  if (direct) {
    const auth = email.authentication;
    if (!auth || (auth.dkim !== "pass" && auth.dmarc !== "pass")) return { ok: false, reason: "failed_auth" };
    user = direct;
    from = bareAddress(email.from);
  } else {
    const confirm = gmailConfirmation(email, byEmail);
    const fwd = confirm ? null : checkAutoForward(email, byEmail);
    if (confirm) {
      user = confirm.user;
      from = confirm.account;
      notice = [
        `Gmail wants to confirm auto-forwarding for ${confirm.account}.`,
        confirm.link ? `Confirm it here: ${confirm.link}` : null,
        confirm.code ? `Or enter code ${confirm.code} in Gmail → Settings → Forwarding.` : null,
        !confirm.link && !confirm.code ? "Open the original email below to confirm it." : null,
      ].filter(Boolean).join(" ");
    } else if (fwd?.ok) {
      user = fwd.user;
      from = fwd.account;
    } else {
      if (fwd && fwd.reason !== "not_a_forward") {
        // Header names only, never values, to debug forwards that don't verify.
        console.warn("auto-forward rejected:", fwd.reason, "headers:", Object.keys(email.headers ?? {}).join(","));
        return { ok: false, reason: fwd.reason === "failed_auth" ? "failed_auth" : "unknown_forwarder" };
      }
      if (header(email.headers, "x-forwarded-for")) console.warn("forward without a Gmail envelope; headers:", Object.keys(email.headers ?? {}).join(","));
      return { ok: false, reason: "unknown_sender" };
    }
  }

  const [row] = await db
    .insert(schema.inboundEmails)
    .values({
      resendEmailId: email.id,
      fromAddress: from,
      userId: user.id,
      ...(notice ? { status: "notice", error: notice } : {}),
      subject: email.subject,
      receivedAt: new Date(email.created_at),
      text: email.text,
      html: email.html,
      headers: email.headers,
      attachments: email.attachments.map((a) => ({
        id: a.id,
        filename: a.filename,
        contentType: a.content_type,
        size: a.size,
      })),
    })
    .onConflictDoNothing({ target: schema.inboundEmails.resendEmailId })
    .returning({ id: schema.inboundEmails.id });
  if (!row) {
    // Lost a race with a concurrent retry of the same webhook
    const again = await db.query.inboundEmails.findFirst({
      where: eq(schema.inboundEmails.resendEmailId, email.id),
      columns: { id: true },
    });
    return { ok: true, id: again!.id, duplicate: true };
  }
  return notice ? { ok: true, id: row.id, notice: true } : { ok: true, id: row.id };
}

const ALERTS_VERSION = 2;

/** Read again, once, recent emails that were set aside before emails could settle alerts. */
export async function rereadIgnored(limit: number): Promise<number> {
  const rows = await db
    .select({ id: schema.inboundEmails.id })
    .from(schema.inboundEmails)
    .where(sql`${schema.inboundEmails.status} = 'ignored' and ${schema.inboundEmails.deadlinesVersion} < ${ALERTS_VERSION} and ${schema.inboundEmails.receivedAt} > now() - interval '30 days'`)
    .orderBy(desc(schema.inboundEmails.receivedAt))
    .limit(limit);
  await Promise.all(rows.map((r) => processEmail(r.id)));
  return rows.length;
}

/** Run extraction for a stored email and save the proposals. Never throws. */
export async function processEmail(id: string): Promise<void> {
  const row = await db.query.inboundEmails.findFirst({ where: eq(schema.inboundEmails.id, id) });
  if (!row) return;
  try {
    const hasPdf = row.attachments.some((a) => a.contentType === "application/pdf");
    // Download URLs expire after an hour, so fetch fresh ones each run.
    const pdfs = hasPdf
      ? (await listReceivedAttachments(row.resendEmailId))
          .filter((a) => a.content_type === "application/pdf")
          .map((a) => ({ filename: a.filename, url: a.download_url, size: a.size }))
      : [];
    // The alerts are a bonus: a problem loading them must not stop a booking.
    const alerts = await openAlerts(row.userId).catch((err) => {
      console.error("inbound: could not load open alerts", err instanceof Error ? err.message : err);
      return undefined;
    });
    const extracted = await extractBooking(
      {
        from: row.fromAddress,
        subject: row.subject,
        receivedAt: row.receivedAt.toISOString(),
        text: row.text,
        html: row.html,
        pdfs,
      },
      { alerts },
    );
    // Before the bookings, so a deadline this email also mentions again stays done.
    const actor = row.userId ?? (await listUsers())[0]?.id;
    const resolved = alerts && actor ? await applyResolves(checkResolves(extracted.resolves, alerts), actor) : [];
    const owner = bookingOwner(extracted, row.userId, row.fromAddress);
    // Bookings land on the calendar straight away; the Inbox keeps a Remove button.
    const proposals: Proposal[] = [];
    if (extracted.isBooking) {
      for (const x of extracted.items) {
        const input = toItemInput(x, row.subject || "Booking", owner);
        const applied = await applyBooking(input, extracted.items, row.userId);
        if (applied.itemId) await replaceEmailDeadlines(applied.itemId, toDeadlineInputs(x));
        proposals.push({ item: input as Record<string, unknown>, state: applied.itemId ? "approved" : "dismissed", itemId: applied.itemId, action: applied.action });
      }
    }
    await db
      .update(schema.inboundEmails)
      .set({
        extracted,
        proposals,
        resolved,
        linkedItemIds: proposals.flatMap((p) => (p.itemId ? [p.itemId] : [])),
        deadlinesVersion: ALERTS_VERSION,
        status: proposals.length || resolved.length ? "done" : "ignored",
        error: proposals.length || resolved.length ? null : extracted.summary || "Nothing for the trip in this email",
        updatedAt: new Date(),
      })
      .where(eq(schema.inboundEmails.id, id));
  } catch (err) {
    console.error("inbound extraction failed", id, err);
    await db
      .update(schema.inboundEmails)
      .set({
        status: "failed",
        error: err instanceof Error ? err.message.slice(0, 500) : "Extraction failed",
        updatedAt: new Date(),
      })
      .where(eq(schema.inboundEmails.id, id));
  }
}

function toInboxEmail(r: Row): InboxEmail {
  const summary =
    r.extracted && typeof r.extracted === "object" && "summary" in r.extracted
      ? String((r.extracted as { summary: unknown }).summary)
      : null;
  return {
    id: r.id,
    fromAddress: r.fromAddress,
    userId: r.userId,
    subject: r.subject,
    receivedAt: r.receivedAt.toISOString(),
    status: r.status as InboxEmail["status"],
    error: r.error,
    summary,
    preview: (r.text ?? "").replace(/\s+/g, " ").trim().slice(0, 280),
    attachments: r.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType })),
    proposals: r.proposals as InboxEmail["proposals"],
    linkedItemIds: r.linkedItemIds,
    resolved: r.resolved.map((x) => ({ label: x.label, userIds: x.userIds, evidence: x.evidence, undone: !!x.undone })),
  };
}

export async function listInbox(): Promise<InboxEmail[]> {
  const rows = await db
    .select()
    .from(schema.inboundEmails)
    .where(ne(schema.inboundEmails.status, "archived"))
    .orderBy(desc(schema.inboundEmails.receivedAt))
    .limit(100);
  return rows.map(toInboxEmail);
}

const settle = (proposals: Proposal[]) => (proposals.some((p) => p.state === "pending") ? "pending" : "done");

/**
 * Approve one proposal: create the item from the (possibly edited) input and
 * link it. The row is locked so two people approving at once can't double-add.
 */
export async function approveProposal(
  id: string,
  index: number,
  input: ItemInputParsed,
  userId: string,
): Promise<{ email: InboxEmail; item: Item } | { error: string; status: 404 | 409 }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(schema.inboundEmails)
      .where(eq(schema.inboundEmails.id, id))
      .for("update");
    const p = row?.proposals[index];
    if (!row || !p) return { error: "not found", status: 404 as const };
    if (p.state !== "pending") return { error: "Already handled", status: 409 as const };
    // Keep who the booking belongs to unless the reviewer changed it.
    const proposed = p.item as Partial<ItemInputParsed>;
    for (const key of ["bookedBy", "bookingPlatform", "bookingAccount"] as const) {
      if (input[key] === undefined && proposed[key] != null) input = { ...input, [key]: proposed[key] };
    }
    const item = await createItem(input, userId, tx);
    const proposals = row.proposals.map((q, i) =>
      i === index ? { item: input as Record<string, unknown>, state: "approved" as const, itemId: item.id } : q,
    );
    const [updated] = await tx
      .update(schema.inboundEmails)
      .set({
        proposals,
        linkedItemIds: sql`array_append(${schema.inboundEmails.linkedItemIds}, ${item.id}::uuid)`,
        status: settle(proposals),
        updatedAt: new Date(),
      })
      .where(eq(schema.inboundEmails.id, id))
      .returning();
    return { email: toInboxEmail(updated), item };
  });
}

export async function dismissProposal(id: string, index: number): Promise<InboxEmail | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(schema.inboundEmails).where(eq(schema.inboundEmails.id, id)).for("update");
    if (!row?.proposals[index] || row.proposals[index].state !== "pending") return null;
    const proposals = row.proposals.map((q, i) => (i === index ? { ...q, state: "dismissed" as const } : q));
    const [updated] = await tx
      .update(schema.inboundEmails)
      .set({ proposals, status: settle(proposals), updatedAt: new Date() })
      .where(eq(schema.inboundEmails.id, id))
      .returning();
    return toInboxEmail(updated);
  });
}

/** Reopen an alert an email ticked off by mistake. */
export async function undoResolved(id: string, index: number, userId: string): Promise<InboxEmail | null> {
  const row = await db.query.inboundEmails.findFirst({ where: eq(schema.inboundEmails.id, id) });
  const r = row?.resolved[index];
  if (!row || !r) return null;
  if (r.undone) return toInboxEmail(row);
  await undoResolution(r, userId);
  const resolved = row.resolved.map((x, i) => (i === index ? { ...x, undone: true } : x));
  const [updated] = await db.update(schema.inboundEmails).set({ resolved, updatedAt: new Date() }).where(eq(schema.inboundEmails.id, id)).returning();
  return toInboxEmail(updated);
}

/** Hide an email from the Inbox. Its stored content stays for reference. */
export async function archiveEmail(id: string): Promise<boolean> {
  const rows = await db
    .update(schema.inboundEmails)
    .set({ status: "archived", updatedAt: new Date() })
    .where(eq(schema.inboundEmails.id, id))
    .returning({ id: schema.inboundEmails.id });
  return rows.length > 0;
}

/** Re-run extraction on a failed or empty email, or one stuck processing (e.g. the function was cut off). */
export async function markForRetry(id: string): Promise<boolean> {
  const rows = await db
    .update(schema.inboundEmails)
    .set({ status: "processing", error: null, updatedAt: new Date() })
    .where(sql`${schema.inboundEmails.id} = ${id} and (${schema.inboundEmails.status} in ('failed', 'ignored') or (${schema.inboundEmails.status} = 'processing' and ${schema.inboundEmails.updatedAt} < now() - interval '10 minutes'))`)
    .returning({ id: schema.inboundEmails.id });
  return rows.length > 0;
}

export async function getEmailBody(id: string) {
  const row = await db.query.inboundEmails.findFirst({
    where: eq(schema.inboundEmails.id, id),
    columns: { text: true, html: true },
  });
  return row ?? null;
}

/**
 * Put one extracted booking on the calendar. A booking whose confirmation code
 * (and type) is already there updates that item instead of duplicating it; a
 * cancellation marks it cancelled.
 */
export async function applyBooking(
  input: ItemInputParsed,
  siblings: Extraction["items"],
  userId: string | null,
): Promise<{ itemId: string | null; action: "added" | "updated" | "cancelled" }> {
  const actor = userId ?? (await listUsers())[0]?.id;
  const cancelled = /^CANCELL?ED:/i.test(input.notes ?? "");
  const code = input.confirmationCode?.trim().toLowerCase();
  let match: { id: string } | undefined;
  if (code) {
    const same = (await listItems({ query: code })).filter(
      (i) => i.confirmationCode?.trim().toLowerCase() === code && i.type === input.type,
    );
    const day = input.startLocal?.slice(0, 10);
    match =
      same.find((i) => day && i.startLocal?.slice(0, 10) === day) ??
      // One item and one segment with this code: a change of dates for the same booking
      (same.length === 1 && siblings.filter((s) => s.confirmationCode?.trim().toLowerCase() === code).length === 1 ? same[0] : undefined);
  }
  if (match) {
    // Fill in what the email says without wiping edits with blanks.
    const patch = Object.fromEntries(
      Object.entries(input).filter(([k, v]) => v != null && v !== "" && !(k === "details" && !Object.keys(v as object).length)),
    ) as Partial<ItemInputParsed>;
    if (cancelled) patch.status = "cancelled";
    await updateItem(match.id, patch, actor);
    return { itemId: match.id, action: cancelled ? "cancelled" : "updated" };
  }
  if (cancelled) return { itemId: null, action: "cancelled" };
  const item = await createItem(input, actor);
  return { itemId: item.id, action: "added" };
}

/** Remove an automatically added booking: delete the item and mark it removed in the Inbox. */
export async function removeProposal(id: string, index: number): Promise<InboxEmail | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(schema.inboundEmails).where(eq(schema.inboundEmails.id, id)).for("update");
    const p = row?.proposals[index];
    if (!row || !p) return null;
    if (p.itemId && p.action === "added") await tx.delete(schema.items).where(eq(schema.items.id, p.itemId));
    const proposals = row.proposals.map((q, i) => (i === index ? { ...q, state: "dismissed" as const } : q));
    const [updated] = await tx
      .update(schema.inboundEmails)
      .set({
        proposals,
        linkedItemIds: proposals.flatMap((q) => (q.state === "approved" && q.itemId ? [q.itemId] : [])),
        updatedAt: new Date(),
      })
      .where(eq(schema.inboundEmails.id, id))
      .returning();
    return toInboxEmail(updated);
  });
}

/**
 * Emails read before the deadline radar existed: read them again for deadlines
 * only and attach those to the items already on the calendar. Returns how many.
 */
export async function backfillEmailDeadlines(limit: number): Promise<number> {
  const rows = await db
    .select()
    .from(schema.inboundEmails)
    .where(sql`${schema.inboundEmails.deadlinesVersion} = 0 and ${schema.inboundEmails.status} in ('done', 'pending') and cardinality(${schema.inboundEmails.linkedItemIds}) > 0`)
    .limit(limit);
  for (const row of rows) {
    const extracted = await extractBooking({
      from: row.fromAddress,
      subject: row.subject,
      receivedAt: row.receivedAt.toISOString(),
      text: row.text,
      html: row.html,
      pdfs: [],
    });
    const items = await listItems();
    const linked = items.filter((i) => row.linkedItemIds.includes(i.id));
    for (const [i, x] of extracted.items.entries()) {
      const code = x.confirmationCode?.trim().toLowerCase();
      const target =
        linked.find((it) => code && it.confirmationCode?.trim().toLowerCase() === code && it.type === x.type) ??
        (linked.length === extracted.items.length ? linked[i] : undefined);
      if (target) await replaceEmailDeadlines(target.id, toDeadlineInputs(x));
    }
    await db.update(schema.inboundEmails).set({ deadlinesVersion: 1 }).where(eq(schema.inboundEmails.id, row.id));
  }
  return rows.length;
}

