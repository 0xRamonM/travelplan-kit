// Usage: npm run trip:set -- [--name "Japan 2027"] [--start 2027-03-01] [--end 2027-03-20|none]
//                            [--destinations "Japan and South Korea"] [--passport ES] [--currency EUR]
// Creates the trip on first run and updates only the fields you pass. The same fields are
// editable in the app under Settings → Trip details.
import { parseArgs } from "node:util";
import { getTrip, tripPatchSchema, updateTrip } from "../server/data.js";

const { values } = parseArgs({
  options: {
    name: { type: "string" },
    start: { type: "string" },
    end: { type: "string" },
    destinations: { type: "string" },
    passport: { type: "string" },
    currency: { type: "string" },
  },
});

const patch = tripPatchSchema.parse({
  name: values.name,
  startDate: values.start,
  endDate: values.end === undefined ? undefined : values.end === "none" ? null : values.end,
  destinations: values.destinations,
  passport: values.passport,
  homeCurrency: values.currency,
});

await getTrip();
const trip = await updateTrip(patch);
console.log(`Trip: ${trip.name}, from ${trip.startDate}${trip.endDate ? ` to ${trip.endDate}` : " (open-ended)"}` +
  `${trip.destinations ? `, ${trip.destinations}` : ""}${trip.passport ? `, ${trip.passport} passports` : ""}, ${trip.homeCurrency}`);
process.exit(0);
