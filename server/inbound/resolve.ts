// Forwarded emails that settle an open alert: a visa approval, an arrival-card
// confirmation, a payment receipt. The model only points at alerts from the list it
// was given; everything it returns is checked here, and each tick can be undone.
import { db } from "../db.js";
import { getTrip, listItems, listUsers } from "../data.js";
import { DEADLINE_META, type Checklist, type Deadline, type Item } from "../../shared/items.js";
import type { Extraction } from "./extract.js";
import { FALLBACK_TZ, localParts, syncChecklists } from "../notify/engine.js";
import { listChecklists, listDeadlines, markChecklistStep, setDeadlineStatus } from "../notify/store.js";

export type Resolution = {
  kind: "entry" | "deadline";
  /** Checklist or deadline id */
  id: string;
  stepId: string | null;
  label: string;
  /** Who was ticked by this email (entry steps only) */
  userIds: string[];
  evidence: string;
  undone?: boolean;
};

type Traveller = { id: string; name: string };
type OpenAlert = { ref: string; kind: "entry" | "deadline"; id: string; stepId: string | null; label: string; line: string; openFor: string[] };
export type AlertContext = { alerts: OpenAlert[]; travellers: (Traveller & { ref: string })[]; forwardedBy: string | null };

export function buildAlerts(checklists: Checklist[], deadlines: Deadline[], items: Map<string, Item>, users: Traveller[], forwardedBy: string | null, today: string): AlertContext {
  const travellers = users.map((u, i) => ({ id: u.id, name: u.name, ref: `T${i + 1}` }));
  const alerts: OpenAlert[] = [];
  const add = (a: Omit<OpenAlert, "ref">) => alerts.push({ ...a, ref: `A${alerts.length + 1}` });
  for (const c of checklists) {
    if (c.arrivalLocal < today) continue;
    for (const s of c.steps) {
      const done = c.done[s.id] ?? [];
      const open = travellers.filter((t) => !done.includes(t.id));
      if (!open.length) continue;
      const kind = s.kind === "visa" ? "visa or travel permit" : "arrival card";
      const already = travellers.filter((t) => done.includes(t.id)).map((t) => t.ref);
      add({
        kind: "entry",
        id: c.id,
        stepId: s.id,
        label: `${c.country}: ${s.label}`,
        openFor: open.map((t) => t.id),
        line: `${kind} · ${c.country}: ${s.label} · arriving ${c.arrivalLocal} · open for ${open.map((t) => t.ref).join(", ")}${already.length ? ` · already done for ${already.join(", ")}` : ""}`,
      });
    }
  }
  for (const d of deadlines) {
    const item = items.get(d.itemId);
    if (d.status !== "open" || !item || item.status === "cancelled") continue;
    const what = [DEADLINE_META[d.kind].label, d.label].filter(Boolean).join(", ");
    add({
      kind: "deadline",
      id: d.id,
      stepId: null,
      label: `${item.title}: ${d.label ?? DEADLINE_META[d.kind].label}`,
      openFor: [],
      line: `deadline · ${what} · due ${d.dueLocal} · for "${item.title}"${item.confirmationCode ? ` (${item.confirmationCode})` : ""}`,
    });
  }
  return { alerts, travellers, forwardedBy };
}

export async function openAlerts(forwardedBy: string | null): Promise<AlertContext> {
  const [trip, items, users, rows] = await Promise.all([getTrip(), listItems(), listUsers(), db.query.users.findMany()]);
  const today = localParts(new Date(), rows.find((r) => r.id === forwardedBy)?.tz || FALLBACK_TZ).date;
  // An approval can arrive before the hourly run has made the checklist.
  await syncChecklists(trip, items, today);
  const [checklists, deadlines] = await Promise.all([listChecklists(), listDeadlines()]);
  return buildAlerts(checklists, deadlines, new Map(items.map((i) => [i.id, i])), users, forwardedBy, today);
}

/** The alert part of the instructions. Empty when nothing is open. */
export function alertPrompt(ctx: AlertContext | undefined): string {
  if (!ctx?.alerts.length) return "\n- There are no open alerts: return resolves empty.";
  const by = ctx.travellers.find((t) => t.id === ctx.forwardedBy)?.ref;
  return `
- resolves: the open alerts below that this email settles, whether or not it is a booking. List every one it settles.
  - A visa or travel permit is settled only when it was approved, granted or issued. "Received", "submitted", "being processed", a payment receipt for it, a reminder or a refusal does not settle it.
  - An arrival card is settled when it was submitted or its QR code issued, and only for the matching arrival date if the email gives one.
  - A payment or deposit deadline is settled when that amount was paid for that same booking. An automatic charge is settled once the card was charged. A free-cancellation deadline is never settled by a confirmation or a payment.
  - Another deadline is settled when the email shows the thing its label asks for is done. If it is about a permit, only when everyone has it, counting those already done.
  - travellers: whose it is. Match names in the email to the travellers (the email may use full names). If it plainly covers all of them, list all. If it doesn't say whose it is, list only the person who forwarded it.
  - A note the forwarder wrote above the forwarded email counts as information about whose it is.
  - When in doubt, leave it out: a wrong tick silences an important reminder.
Travellers: ${ctx.travellers.map((t) => `${t.ref} = ${t.name}${t.ref === by ? " (forwarded this email)" : ""}`).join("; ")}
<open_alerts>
${ctx.alerts.map((a) => `${a.ref}: ${a.line}`).join("\n")}
</open_alerts>`;
}

/** Keep only what points at a real open alert and a real traveller who still needs it. */
export function checkResolves(raw: Extraction["resolves"], ctx: AlertContext): Resolution[] {
  const out = new Map<string, Resolution>();
  for (const r of raw) {
    const a = ctx.alerts.find((x) => x.ref === r.alert.trim());
    if (!a) continue;
    const named = r.travellers.flatMap((ref) => ctx.travellers.find((t) => t.ref === ref.trim())?.id ?? []);
    const who = named.length ? named : ctx.forwardedBy ? [ctx.forwardedBy] : [];
    const userIds = a.kind === "entry" ? a.openFor.filter((id) => who.includes(id)) : [];
    if (a.kind === "entry" && !userIds.length) continue;
    const before = out.get(a.ref);
    out.set(a.ref, {
      kind: a.kind,
      id: a.id,
      stepId: a.stepId,
      label: a.label.slice(0, 200),
      userIds: [...new Set([...(before?.userIds ?? []), ...userIds])],
      evidence: r.evidence.trim().slice(0, 200),
    });
  }
  return [...out.values()];
}

/** Tick them off. Returns the ones that were still there to tick. */
export async function applyResolves(list: Resolution[], actor: string): Promise<Resolution[]> {
  const done: Resolution[] = [];
  for (const r of list) {
    const ok = r.kind === "entry" ? await markChecklistStep(r.id, r.stepId!, r.userIds, true) : await setDeadlineStatus(r.id, "done", actor);
    if (ok) done.push(r);
  }
  return done;
}

export async function undoResolution(r: Resolution, actor: string) {
  if (r.kind === "entry") await markChecklistStep(r.id, r.stepId!, r.userIds, false);
  else await setDeadlineStatus(r.id, "open", actor);
}
