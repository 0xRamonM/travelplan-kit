// Run with `npm test`. No database is touched; the URL only satisfies the import.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ANYWHERE, freeTime, ideaPlaceKey, tripPlaces, type Suggestion } from "../../shared/places.js";
import type { Item } from "../../shared/items.js";

process.env.DATABASE_URL ??= "postgres://x:x@localhost:1/x";
const { dayPlan, mergeSuggestions, seenLink } = await import("./ideas.js");

const stay = (title: string, from: string, to: string, over: Partial<Item> = {}) =>
  ({ id: title, type: "hotel", status: "booked", title, startLocal: from, endLocal: to, details: {}, locationName: null, address: null, ...over }) as Item;
const idea = (over: Partial<Item>) => ({ id: "i", type: "activity", status: "idea", title: "x", startLocal: null, details: {}, ideaWeek: null, ideaPlace: null, locationName: null, address: null, ...over }) as Item;
const city = (c: string) => ({ details: { city: c } });
// 2027-03-01 is a Monday
const items = [
  stay("Flat", "2027-03-01", "2027-03-05", city("Tokyo")),
  stay("Hotel", "2027-03-05", "2027-03-09", city("tokyo")),
  stay("Ryokan", "2027-03-09", "2027-03-11", { address: "1 Gion St, Kyoto 605-0001, Japan" }),
  stay("Flat again", "2027-03-11", "2027-03-12", city("Tokyo")),
  stay("Cancelled", "2027-03-12", "2027-03-15", { ...city("Osaka"), status: "cancelled" }),
];
const places = tripPlaces(items);

test("stays in one town are one place, and coming back is a second visit", () => {
  assert.deepEqual(places.map((p) => [p.name, p.nights, p.visits.length]), [["Tokyo", 9, 2], ["Kyoto", 2, 1]]);
});

test("free time counts workday evenings and weekend days still ahead", () => {
  assert.deepEqual(freeTime(places[0], "2027-02-01", true), { nights: 9, workdays: 7, freeDays: 2 });
  assert.deepEqual(freeTime(places[0], "2027-03-07", true), { nights: 3, workdays: 2, freeDays: 1 });
  assert.equal(freeTime(places[0], "2027-02-01", false).freeDays, 9);
  assert.match(dayPlan(places[0], items, "2027-02-01", true), /^Mon 2027-03-01: works, evening free, arrives\n/);
  assert.match(dayPlan(places[0], items, "2027-02-01", true), /Sat 2027-03-06: free day/);
});

test("ideas find their place", () => {
  assert.equal(ideaPlaceKey(idea({ ideaPlace: "Kyoto" }), places), "kyoto");
  assert.equal(ideaPlaceKey(idea({ locationName: "Nishiki Market, Kyoto" }), places), "kyoto");
  assert.equal(ideaPlaceKey(idea({ ideaWeek: "2027-02-22" }), places), null);
  assert.equal(ideaPlaceKey(idea({ ideaWeek: "2027-03-01" }), places), "tokyo");
  assert.equal(ideaPlaceKey(idea({ ideaPlace: ANYWHERE, locationName: "Kyoto" }), places), null);
});

test("repeats are dropped and links must have been seen", () => {
  const s = { title: "Tea house", type: "food", slot: "short", why: "w", tip: null, area: null, duration: null, cost: null, url: null } as const;
  const old: Suggestion[] = [{ ...s, id: "1", state: "dismissed", itemId: null }];
  assert.deepEqual(mergeSuggestions(old, [{ ...s, title: "tea  house" }, { ...s, title: "Onsen" }]).map((x) => x.title), ["Onsen", "Tea house"]);
  assert.equal(seenLink("https://made-up.test/x", "https://real.test"), null);
  assert.equal(seenLink("https://www.real.test/x", "see https://real.test/home"), "https://www.real.test/x");
  assert.equal(seenLink("javascript:alert(1)", "javascript:alert(1)"), null);
});
