// Run with `npm test`. Made-up bookings only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAlerts, deadlineAction } from "../../shared/alerts.js";
import type { Checklist, Deadline, Item } from "../../shared/items.js";

const today = "2027-03-10";
const items = new Map([
  ["h", { id: "h", title: "Harbour Hotel", status: "booked" } as Item],
  ["f", { id: "f", title: "Flight", status: "booked", startLocal: "2027-03-16T10:00" } as Item],
]);
const due = (over: Partial<Deadline>) => ({ id: "d", itemId: "h", kind: "payment_due", dueLocal: "2027-03-11", label: null, status: "open", ...over }) as Deadline;
const buckets = (d: Deadline[], c: Checklist[] = []) => buildAlerts(d, c, items, ["a", "b"], today).open.map((x) => x.bucket);

test("deadlines are grouped by how soon they are", () => {
  assert.deepEqual(buckets([due({ dueLocal: "2027-03-30" }), due({ dueLocal: "2027-03-15" }), due({}), due({ dueLocal: "2027-03-08" })]), ["now", "now", "week", "later"]);
});

test("a free cancellation that has passed is finished, an unpaid bill is not", () => {
  const r = buildAlerts([due({ id: "x", kind: "free_cancellation", dueLocal: "2027-03-08" }), due({ id: "y", dueLocal: "2027-03-08" })], [], items, ["a"], today);
  assert.deepEqual([r.open.map((a) => a.id), r.done.map((a) => a.id)], [["y"], ["x"]]);
});

test("a permit turns urgent a week ahead and stays until everyone has it", () => {
  const c = (done: Checklist["done"]): Checklist => ({
    id: "c", country: "Japan", arrivalLocal: "2027-03-17", itemId: "f", done, summary: null,
    steps: [
      { id: "permit", kind: "visa", label: "Permit", url: "https://example.test", note: null, opensOn: null },
      { id: "card", kind: "arrival", label: "Card", url: "https://example.test", note: null, opensOn: "2027-03-15" },
    ],
  });
  const r = buildAlerts([], [c({ permit: ["a"] })], items, ["a", "b"], today);
  assert.deepEqual(r.open.map((a) => [a.id, a.bucket]), [["c:card", "week"], ["c:permit", "now"]]);
  assert.equal(buildAlerts([], [c({ permit: ["a", "b"] })], items, ["a", "b"], today).done.length, 1);
});

test("the wording names the booking only where it helps", () => {
  assert.equal(deadlineAction(due({ kind: "deposit_due" }), "Harbour Hotel"), "Pay the deposit for Harbour Hotel");
  assert.equal(deadlineAction(due({ kind: "deposit_due" })), "Pay the deposit");
});
