// Run with `npm test`. No database is touched; the URL only satisfies the import.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Checklist, Deadline, Item } from "../../shared/items.js";

process.env.DATABASE_URL ??= "postgres://x:x@localhost:1/x";
const { alertPrompt, buildAlerts, checkResolves } = await import("./resolve.js");

const users = [{ id: "u1", name: "Alex" }, { id: "u2", name: "Sam" }];
const step = { id: "permit", kind: "visa" as const, label: "Travel permit", url: "https://example.test", note: null, opensOn: null };
const list = (done: Checklist["done"] = {}, arrivalLocal = "2027-03-02"): Checklist => ({ id: "c1", country: "Japan", arrivalLocal, itemId: null, steps: [step], done, summary: null });
const items = new Map([["i1", { id: "i1", title: "Hotel", status: "booked", confirmationCode: "HB1" } as Item]]);
const due = { id: "d1", itemId: "i1", kind: "payment_due", dueLocal: "2027-03-01", dueTz: null, label: null, status: "open" } as Deadline;
const ctx = (done?: Checklist["done"]) => buildAlerts([list(done)], [due], items, users, "u1", "2027-02-20");

test("an approval for both ticks both", () => {
  const r = checkResolves([{ alert: "A1", travellers: ["T1", "T2"], evidence: "approved" }], ctx());
  assert.deepEqual(r[0].userIds, ["u1", "u2"]);
});

test("an approval that names nobody counts only for the forwarder", () => {
  assert.deepEqual(checkResolves([{ alert: "A1", travellers: [], evidence: "" }], ctx())[0].userIds, ["u1"]);
  // Already done for the forwarder: nothing left to tick, and nobody else is guessed.
  assert.equal(checkResolves([{ alert: "A1", travellers: [], evidence: "" }], ctx({ permit: ["u1"] })).length, 0);
});

test("alerts and people that don't exist are dropped", () => {
  assert.equal(checkResolves([{ alert: "A9", travellers: ["T1"], evidence: "" }], ctx()).length, 0);
  assert.deepEqual(checkResolves([{ alert: "A1", travellers: ["T9", "T2"], evidence: "" }], ctx())[0].userIds, ["u2"]);
});

test("only open alerts are offered", () => {
  assert.equal(ctx({ permit: ["u1", "u2"] }).alerts.length, 1); // the payment is left
  assert.equal(buildAlerts([list({}, "2027-02-01")], [{ ...due, status: "done" }], items, users, "u1", "2027-02-20").alerts.length, 0);
  assert.match(alertPrompt(ctx({ permit: ["u1"] })), /open for T2 · already done for T1/);
});
