import assert from "node:assert/strict";
import { test } from "node:test";
import type { Item } from "../../shared/items.js";
import { diaryToday, pagesOf, placeOn, stretches, wallMonths } from "./diaryDays.js";
import { toPeaks } from "./recorder.js";

const note = (day: string) => ({ day, userId: "a", text: "x" });
const stay = (startLocal: string, endLocal: string | null, locationName: string, status = "booked") => ({ type: "hotel", status, title: "Room", startLocal, endLocal, locationName }) as Item;

test("the day changes at midnight", () => {
  assert.equal(diaryToday(new Date(2030, 11, 31, 23, 59)), "2030-12-31");
  assert.equal(diaryToday(new Date(2031, 0, 1, 0, 1)), "2031-01-01");
});

test("the wall reaches from the first page to the end of the trip", () => {
  assert.deepEqual(wallMonths(["2030-12-28"], "2031-01-01", null, "2031-02-03"), { first: "2030-12", last: "2031-02" });
  assert.deepEqual(wallMonths([], "2031-01-01", "2031-05-10", "2031-01-02"), { first: "2031-01", last: "2031-05" });
});

test("missed days of the trip can be filled in; days outside it aren't nagged about", () => {
  const list = stretches(pagesOf([], [note("2030-02-25"), note("2030-03-03")]), "2030-03-01", null, "2030-03-05");
  assert.deepEqual(
    list.map((s) => (s.kind === "day" ? s.page.day : s.days)),
    [["2030-03-04"], "2030-03-03", ["2030-03-01", "2030-03-02"], "2030-02-25"],
  );
});

test("no gaps before the trip starts or after it ends", () => {
  assert.deepEqual(stretches(new Map(), "2030-03-10", null, "2030-03-05"), []);
  assert.deepEqual(stretches(new Map(), "2030-03-01", "2030-03-02", "2030-03-09"), [{ kind: "empty", days: ["2030-03-01", "2030-03-02"] }]);
});

test("the stamp shows where that night was spent, not a cancelled stay", () => {
  const items = [stay("2030-03-01", "2030-03-03", "Old Town", "cancelled"), stay("2030-03-01", "2030-03-03", "Harbour"), stay("2030-03-03", "2030-03-05", "Hills")];
  assert.equal(placeOn(items, "2030-03-02"), "Harbour");
  assert.equal(placeOn(items, "2030-03-03"), "Hills");
});

test("a waveform always has the same number of bars", () => {
  assert.equal(toPeaks([0.1, 0.2], 48).length, 48);
  const long = toPeaks(Array.from({ length: 1500 }, (_, i) => (i === 700 ? 0.5 : 0.1)), 48);
  assert.equal(long.length, 48);
  assert.equal(Math.max(...long), 100);
});
