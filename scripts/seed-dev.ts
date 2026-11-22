// Local development only: two test users and a handful of sample plans.
// Usage: npm run seed:dev   (refuses to run against a non-local database)
import { db, schema } from "../server/db.js";
import { hashPassword } from "../server/auth.js";
import { createItem, createExpense, getTrip, updateTrip } from "../server/data.js";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
  console.error("seed:dev only runs against a local database");
  process.exit(1);
}

// Test logins for local dev
const DEV_PASSWORD = "devpassword123";
const passwordHash = await hashPassword(DEV_PASSWORD);
const users = await db
  .insert(schema.users)
  .values([
    { email: "you@example.test", name: "You", color: "#A8D8F0", passwordHash },
    { email: "partner@example.test", name: "Partner", color: "#F7B7C8", passwordHash },
  ])
  .onConflictDoUpdate({ target: schema.users.email, set: { passwordHash } })
  .returning();
const [a, b] = users;

await getTrip();
await updateTrip({ name: "Down under & beyond", startDate: "2027-01-01", endDate: null, destinations: "New Zealand, Australia, Japan and the Philippines", passport: "ES", homeCurrency: "EUR" });
await db.delete(schema.items);
await db.delete(schema.expenses);

const plans = [
  { type: "flight", status: "booked", title: "Madrid → Auckland", startLocal: "2027-01-05T21:30", startTz: "Europe/Madrid", endLocal: "2027-01-07T09:15", endTz: "Pacific/Auckland", confirmationCode: "QZ7K2P", details: { airline: "Qatar Airways", flightNumber: "QR148 / QR920", from: "MAD", to: "AKL", seats: "41A, 41B" }, costAmount: "2380", costCurrency: "EUR", paidBy: a.id },
  { type: "hotel", status: "booked", title: "Ponsonby apartment", startLocal: "2027-01-07", endLocal: "2027-01-10", allDay: true, locationName: "Auckland", address: "12 Ponsonby Rd, Auckland", confirmationCode: "HB-88213", details: { checkInTime: "14:00", checkOutTime: "10:00" }, costAmount: "540", costCurrency: "NZD", paidBy: b.id },
  { type: "car", status: "booked", title: "Campervan, North → South", startLocal: "2027-01-10T10:00", startTz: "Pacific/Auckland", endLocal: "2027-01-24T10:00", endTz: "Pacific/Auckland", details: { company: "Jucy", pickupLocation: "Auckland Airport", dropoffLocation: "Queenstown", vehicle: "Jucy Condo" }, costAmount: "1890", costCurrency: "NZD", paidBy: a.id },
  { type: "activity", status: "planned", title: "Tongariro Alpine Crossing", startLocal: "2027-01-13T06:30", startTz: "Pacific/Auckland", endLocal: "2027-01-13T15:00", endTz: "Pacific/Auckland", locationName: "Tongariro National Park", notes: "Book the shuttle from Mangatepopo. Check the weather the night before." },
  { type: "transport", status: "booked", title: "Interislander ferry", startLocal: "2027-01-16T08:45", startTz: "Pacific/Auckland", endLocal: "2027-01-16T12:15", endTz: "Pacific/Auckland", details: { operator: "Interislander", from: "Wellington", to: "Picton" }, costAmount: "310", costCurrency: "NZD", paidBy: b.id },
  { type: "food", status: "planned", title: "Fergburger", startLocal: "2027-01-23T19:00", startTz: "Pacific/Auckland", locationName: "Queenstown" },
  { type: "flight", status: "planned", title: "Queenstown → Sydney", startLocal: "2027-01-24T13:00", startTz: "Pacific/Auckland", endLocal: "2027-01-24T14:30", endTz: "Australia/Sydney", details: { airline: "Qantas", from: "ZQN", to: "SYD" } },
  { type: "activity", status: "idea", title: "Onsen day in Hakone", locationName: "Hakone, Japan" },
  { type: "activity", status: "idea", title: "Hobbiton tour", locationName: "Matamata", ideaWeek: "2027-01-08" },
  { type: "food", status: "idea", title: "Green-lipped mussels in Havelock", locationName: "Havelock", ideaWeek: "2027-01-15" },
  { type: "activity", status: "idea", title: "Island hopping in El Nido", locationName: "Palawan, Philippines", notes: "Tour A + C, someone said go early" },
] as const;

for (const p of plans) await createItem({ ...p, details: "details" in p ? { ...p.details } : {} } as never, a.id);
await createExpense({ date: "2027-01-08", description: "SIM cards", category: "other", amount: "58", currency: "NZD", paidBy: a.id }, a.id);
await createExpense({ date: "2027-01-09", description: "Dinner at Ponsonby Central", category: "food", amount: "96.50", currency: "NZD", paidBy: b.id }, b.id);

console.log(`Seeded. Log in as you@example.test or partner@example.test with password ${DEV_PASSWORD}`);
process.exit(0);
