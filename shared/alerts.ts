// The to-do list behind Inbox → Alerts, and the wording it shares with the notifications.
import { DEADLINE_META, ENTRY_SHOWN_DAYS, type Checklist, type ChecklistStep, type Deadline, type Item } from "./items.js";
import { nightsBetween } from "./time.js";

/** What to do about a deadline. Without a name, for places that already show the booking. */
export function deadlineAction(d: Deadline, name?: string): string {
  switch (d.kind) {
    case "free_cancellation":
      return name ? `Keep or cancel ${name}` : "Keep or cancel";
    case "payment_due":
      return name ? `Pay for ${name}` : "Pay";
    case "deposit_due":
      return name ? `Pay the deposit for ${name}` : "Pay the deposit";
    case "auto_charge":
      return name ? `Card gets charged for ${name}` : "Card gets charged";
    default:
      return d.label ?? (name ? `Something is due for ${name}` : DEADLINE_META.other.label);
  }
}

const ENTRY_ACTIONS: Record<string, string> = {
  nzeta: "Apply for your NZeTA for New Zealand",
  nztd: "Fill in the New Zealand Traveller Declaration",
  evisitor: "Apply for your Australia eVisitor visa (free)",
  vjw: "Fill in Visit Japan Web before you land",
  etravel: "Register on eTravel for the Philippines",
};
/** What to do about an entry requirement. */
export function stepAction(country: string, step: Pick<ChecklistStep, "id" | "kind" | "label">): string {
  if (step.id === "check") return `Check what you need to enter ${country}`;
  return ENTRY_ACTIONS[step.id] ?? (step.kind === "visa" ? `Apply for ${step.label} (${country})` : `Fill in the ${country} arrival card`);
}

export type Bucket = "now" | "week" | "later";
export type Alert =
  | { kind: "deadline"; id: string; bucket: Bucket; date: string; deadline: Deadline; item: Item }
  | { kind: "entry"; id: string; bucket: Bucket; date: string; checklist: Checklist; step: ChecklistStep; flight: Item | undefined; doneBy: string[] };

const byDays = (days: number): Bucket => (days <= 1 ? "now" : days <= 7 ? "week" : "later");

/** Everything open, soonest first, and what's finished. */
export function buildAlerts(deadlines: Deadline[], checklists: Checklist[], items: Map<string, Item>, userIds: string[], today: string): { open: Alert[]; done: Alert[] } {
  const open: Alert[] = [];
  const done: Alert[] = [];
  for (const d of deadlines) {
    const item = items.get(d.itemId);
    if (!item || item.status === "cancelled") continue;
    const date = d.dueLocal.slice(0, 10);
    const days = nightsBetween(today, date);
    const alert: Alert = { kind: "deadline", id: d.id, bucket: byDays(days), date: d.dueLocal, deadline: d, item };
    // Once the free-cancellation date or the charge has passed there's nothing left to do.
    const passed = days < 0 && (d.kind === "free_cancellation" || d.kind === "auto_charge");
    (d.status === "done" || passed ? done : open).push(alert);
  }
  for (const c of checklists) {
    if (c.arrivalLocal < today || nightsBetween(today, c.arrivalLocal) > ENTRY_SHOWN_DAYS) continue;
    const flight = c.itemId ? items.get(c.itemId) : undefined;
    const departs = flight?.startLocal ?? c.arrivalLocal;
    const days = nightsBetween(today, departs.slice(0, 10));
    for (const step of c.steps) {
      const doneBy = (c.done[step.id] ?? []).filter((u) => userIds.includes(u));
      const finished = doneBy.length >= userIds.length;
      // A permit takes days to come through, so it turns urgent a week before the flight.
      let bucket: Bucket = step.kind === "visa" ? (days <= 7 ? "now" : days <= 14 ? "week" : "later") : byDays(days);
      if (step.opensOn && step.opensOn > today) bucket = nightsBetween(today, step.opensOn) <= 7 ? "week" : "later";
      (finished ? done : open).push({ kind: "entry", id: `${c.id}:${step.id}`, bucket, date: step.opensOn && step.opensOn > today ? step.opensOn : departs, checklist: c, step, flight, doneBy });
    }
  }
  open.sort((a, b) => a.date.localeCompare(b.date));
  done.sort((a, b) => b.date.localeCompare(a.date));
  return { open, done };
}
