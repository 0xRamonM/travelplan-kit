// Times are stored as local wall-clock strings plus an IANA zone, because that is
// how bookings are written ("departs 10:05 Auckland, arrives 17:40 Tokyo").

function offsetMinutes(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - utcMs) / 60000);
}

/** Convert "YYYY-MM-DDTHH:mm" in `tz` to a UTC epoch in ms. */
export function zonedToUtc(local: string, tz: string | null | undefined): number {
  const [d, t = "00:00"] = local.split("T");
  const [y, m, day] = d.split("-").map(Number);
  const [hh, mm] = t.split(":").map(Number);
  const naive = Date.UTC(y, m - 1, day, hh, mm);
  if (!tz) return naive;
  try {
    // Two passes handle DST boundaries well enough for travel bookings.
    let guess = naive - offsetMinutes(naive, tz) * 60000;
    guess = naive - offsetMinutes(guess, tz) * 60000;
    return guess;
  } catch {
    return naive;
  }
}

export function datePart(local: string | null | undefined): string | null {
  return local ? local.slice(0, 10) : null;
}

export function timePart(local: string | null | undefined): string | null {
  return local && local.length > 10 ? local.slice(11, 16) : null;
}

/** Add days to a YYYY-MM-DD string. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function nightsBetween(start: string, end: string): number {
  const a = Date.UTC(...(start.slice(0, 10).split("-").map(Number) as [number, number, number]));
  const b = Date.UTC(...(end.slice(0, 10).split("-").map(Number) as [number, number, number]));
  return Math.round((b - a) / 86400000);
}

export function durationMinutes(
  startLocal: string,
  startTz: string | null,
  endLocal: string,
  endTz: string | null,
): number {
  return Math.round((zonedToUtc(endLocal, endTz ?? startTz) - zonedToUtc(startLocal, startTz)) / 60000);
}

export function tzShort(tz: string | null | undefined, at?: string | null): string {
  if (!tz) return "";
  try {
    const when = at ? new Date(zonedToUtc(at, tz)) : new Date();
    const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" })
      .formatToParts(when)
      .find((p) => p.type === "timeZoneName");
    return part?.value ?? tz;
  } catch {
    return tz;
  }
}
