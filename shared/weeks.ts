// Trip weeks count from the trip's first day: week 1 = start .. start+6.
import { addDays, nightsBetween } from "./time.js";

export type TripWeek = { index: number; start: string; end: string };

export function weekStartFor(tripStart: string, date: string): string {
  const offset = Math.floor(nightsBetween(tripStart, date) / 7);
  return addDays(tripStart, Math.max(0, offset) * 7);
}

export function tripWeeks(tripStart: string, through: string): TripWeek[] {
  const weeks: TripWeek[] = [];
  for (let i = 0, start = tripStart; start <= through; i++, start = addDays(start, 7)) {
    weeks.push({ index: i + 1, start, end: addDays(start, 6) });
  }
  return weeks;
}

export { countryForRoute, countryForTz } from "./countries.js";
