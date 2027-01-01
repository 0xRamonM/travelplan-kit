// Run with `npm test`. No database is touched; the URL only satisfies the import.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Item } from "../../shared/items.js";

process.env.DATABASE_URL ??= "postgres://x:x@localhost:1/x";
const { landedIn, settleTown } = await import("./cities.js");

const item = (over: Partial<Item>) => ({ id: "x", type: "hotel", status: "booked", title: "City Flat", startLocal: "2027-03-02", endLocal: "2027-03-06", startTz: null, endTz: null, details: {}, locationName: null, address: null, ...over }) as Item;
const flight = item({ id: "f", type: "flight", title: "Santiago → Auckland (XX1)", startLocal: "2027-03-01T02:00", startTz: "America/Santiago", endLocal: "2027-03-02T07:00", endTz: "Pacific/Auckland" });
const trip = { name: "Trip", destinations: "New Zealand and Japan" };
const office = "Booking.com B.V., Oosterdokskade 163, 1011 DL Amsterdam, Netherlands";
const answer = { town: "Amsterdam", country: "NL", savedAddressIsProperty: true, propertyAddress: "" };

test("the booking company's office is never the town", () => {
  const stay = item({ address: office, locationName: "Amsterdam" });
  assert.deepEqual(landedIn([flight, stay], stay), { city: "Auckland", country: "NZ" });
  assert.deepEqual(settleTown(answer, stay, [flight, stay], trip), { city: "Auckland", address: null, locationName: "Auckland" });
  // Nothing to go on: no town rather than a wrong one
  assert.deepEqual(settleTown(answer, stay, [stay], trip), { city: null, address: null, locationName: null });
});

test("a real trip to Amsterdam stays Amsterdam", () => {
  const there = item({ id: "f2", type: "flight", title: "Madrid → Amsterdam", startLocal: "2027-03-01T10:00", startTz: "Europe/Madrid", endLocal: "2027-03-01T12:30", endTz: "Europe/Amsterdam" });
  const stay = item({ address: "Keizersgracht 1, Amsterdam" });
  assert.deepEqual(settleTown(answer, stay, [there, stay], trip), { city: "Amsterdam" });
});

test("a town further from the airport is kept, and a wrong address is replaced", () => {
  const stay = item({ address: office });
  assert.deepEqual(settleTown({ town: "Rotorua", country: "NZ", savedAddressIsProperty: false, propertyAddress: "1 Lake Rd, Rotorua" }, stay, [flight, stay], trip), { city: "Rotorua", address: "1 Lake Rd, Rotorua" });
  // No flight booked there yet, but it isn't an office town either
  assert.equal(settleTown({ town: "Seoul", country: "KR", savedAddressIsProperty: true, propertyAddress: "" }, stay, [flight, stay], trip).city, "Seoul");
});
