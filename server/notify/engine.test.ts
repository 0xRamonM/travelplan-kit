// Run with `npm test`. No database is touched; the URL only satisfies the import.
import { test } from "node:test";
import assert from "node:assert/strict";
import { nightsBetween } from "../../shared/time.js";
import type { Checklist, Item } from "../../shared/items.js";

process.env.DATABASE_URL ??= "postgres://x:x@localhost:1/x";
const { _test, arrivals } = await import("./engine.js");
const { stepsFor } = await import("./entry.js");

const flight = (over: Partial<Item> = {}) =>
  ({ id: "f1", type: "flight", status: "booked", title: "Santiago → Auckland (XX1)", startLocal: "2027-03-01T02:00", startTz: "America/Santiago", endLocal: "2027-03-02T07:00", endTz: "Pacific/Auckland", details: {}, ...over }) as Item;
const checklist = (done: Checklist["done"] = {}): Checklist => ({
  id: "c1", country: "New Zealand", arrivalLocal: "2027-03-02", itemId: "f1", done, summary: null,
  steps: stepsFor("NZ", "2027-03-02", "ES", "2027-03-01").steps,
});
const run = (date: string, hour = 9, done?: Checklist["done"]) =>
  _test.entryReminders([checklist(done)], new Map([["f1", flight()]]), "me", { date, hour });

test("a permit is repeated every day of the last week, then stops when ticked", () => {
  const keys = new Set<string>();
  for (const d of ["2027-02-22", "2027-02-23", "2027-02-24", "2027-02-25", "2027-02-26", "2027-02-27", "2027-02-28"]) {
    const r = run(d).find((x) => x.key.includes("nzeta"));
    assert.ok(r?.urgent, d);
    keys.add(r.key);
  }
  assert.equal(keys.size, 7);
  assert.equal(run("2027-02-27", 9, { nzeta: ["me"] }).length, 0);
  assert.equal(run("2027-02-27", 9, { nzeta: ["someone-else"] }).length, 1);
});

test("the arrival card is raised before take-off, not after", () => {
  assert.ok(run("2027-02-28").some((r) => r.key.includes("nztd")));
  assert.equal(run("2027-03-01").length, 0); // left at 02:00
});

test("a flight typed in with one time zone still counts as an arrival", () => {
  assert.equal(arrivals([flight({ endTz: "America/Santiago" })], "ES")[0]?.code, "NZ");
  assert.equal(arrivals([flight({ endTz: null })], "ES")[0]?.code, "NZ");
  assert.equal(arrivals([flight({ title: "Auckland → Queenstown", startTz: "Pacific/Auckland" })], "ES").length, 0);
});

test("days are counted right across month ends", () => {
  assert.equal(nightsBetween("2027-02-22", "2027-03-01"), 7);
  assert.equal(nightsBetween("2027-01-30", "2027-02-02"), 3);
  assert.equal(nightsBetween("2026-11-29", "2026-12-02"), 3);
  assert.equal(nightsBetween("2026-12-29", "2027-01-01"), 3);
});
