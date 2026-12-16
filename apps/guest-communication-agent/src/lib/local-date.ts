// Calendar dates as YYYY-MM-DD strings: local dates in an IANA time zone and day arithmetic in UTC,
// so no date ever shifts with the server's own time zone.

const DAY_MS = 86_400_000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

// The date of an instant in an IANA time zone.
export function localDate(utcMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(utcMs));
}

// Today's date in an IANA time zone.
export function todayIn(timeZone: string, now: Date): string {
  return localDate(now.getTime(), timeZone);
}

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  // LANDMINE: a NaN check alone is not enough; V8 silently rolls an impossible day over
  // ("2026-02-31" parses as 2026-03-03) instead of rejecting it, so the parsed date has to
  // round-trip back to the input.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// The English weekday name of a YYYY-MM-DD date.
export function weekdayOf(date: string): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] as string;
}
