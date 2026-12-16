import ICAL from "ical.js";

// Reads an iCalendar file into busy date ranges [start, end) in the unit's timezone. Only the UID
// and the dates leave this module: never a summary or description (guest names live there).

const MAX_EVENTS = 5000;
const OLD_EVENT_DAYS = 30;
const PARSE_ERROR = "The calendar file could not be read.";

export interface ParsedEvent {
  uid: string;
  start: string;
  end: string;
}

export interface SkipCounts {
  recurring: number;
  old: number;
  cancelled: number;
  noUid: number;
  invalid: number;
}

export type ParseResult =
  | { ok: true; events: ParsedEvent[]; skipped: SkipCounts }
  | { ok: false; message: typeof PARSE_ERROR };

type IcalTime = InstanceType<typeof ICAL.Time>;
type IcalComponent = InstanceType<typeof ICAL.Component>;
type IcalTimezone = InstanceType<typeof ICAL.Timezone>;

const DAY_MS = 86_400_000;

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function wallDate(time: IcalTime): string {
  return `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}`;
}

function wallAsUtcMs(time: IcalTime): number {
  return Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
}

function isIanaZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

// How far the zone's wall clock is ahead of UTC at the instant utcMs.
function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtc - utcMs;
}

function wallToInstant(wallMs: number, timeZone: string): number {
  const guess = wallMs - zoneOffsetMs(wallMs, timeZone);
  return wallMs - zoneOffsetMs(guess, timeZone);
}

function localDate(utcMs: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(utcMs));
}

// Today's date in the unit's timezone.
export function todayIn(timeZone: string, now: Date): string {
  return localDate(now.getTime(), timeZone);
}

// The date of a DATE or DATE-TIME value in the unit's timezone. A floating time (or a TZID that
// is neither IANA nor defined in the file) is read as the unit's local time.
function toUnitDate(
  time: IcalTime,
  tzid: string | null,
  zones: Map<string, IcalTimezone>,
  timeZone: string,
): string {
  if (time.isDate) {
    return wallDate(time);
  }
  if (time.zone === ICAL.Timezone.utcTimezone) {
    return localDate(wallAsUtcMs(time), timeZone);
  }
  if (tzid) {
    const fileZone = zones.get(tzid);
    if (fileZone) {
      const zoned = ICAL.Time.fromData(
        {
          year: time.year,
          month: time.month,
          day: time.day,
          hour: time.hour,
          minute: time.minute,
          second: time.second,
        },
        fileZone,
      );
      return localDate(zoned.toUnixTime() * 1000, timeZone);
    }
    if (isIanaZone(tzid)) {
      return localDate(wallToInstant(wallAsUtcMs(time), tzid), timeZone);
    }
  }
  return wallDate(time);
}

function propertyTime(
  event: IcalComponent,
  name: "dtstart" | "dtend",
): { time: IcalTime; tzid: string | null } | null {
  const property = event.getFirstProperty(name);
  if (!property) {
    return null;
  }
  const value = property.getFirstValue();
  if (!(value instanceof ICAL.Time)) {
    return null;
  }
  const tzid = property.getParameter("tzid");
  return { time: value, tzid: typeof tzid === "string" ? tzid : null };
}

// VTIMEZONEs of this file only, kept local: ICAL.TimezoneService is process global and two feeds
// may define the same TZID differently.
function fileZones(root: IcalComponent): Map<string, IcalTimezone> {
  const zones = new Map<string, IcalTimezone>();
  for (const component of root.getAllSubcomponents("vtimezone")) {
    const tzid = component.getFirstPropertyValue("tzid");
    if (typeof tzid === "string" && !isIanaZone(tzid)) {
      zones.set(tzid, new ICAL.Timezone(component));
    }
  }
  return zones;
}

export function parseFeed(
  text: string,
  { timeZone, today }: { timeZone: string; today: string },
): ParseResult {
  let root: IcalComponent;
  try {
    const parsed: unknown = ICAL.parse(text);
    if (!Array.isArray(parsed) || parsed[0] !== "vcalendar") {
      return { ok: false, message: PARSE_ERROR };
    }
    root = new ICAL.Component(parsed as [string, unknown[], unknown[]]);
  } catch {
    return { ok: false, message: PARSE_ERROR };
  }

  const vevents = root.getAllSubcomponents("vevent");
  if (vevents.length > MAX_EVENTS) {
    return { ok: false, message: PARSE_ERROR };
  }

  const zones = fileZones(root);
  const oldBefore = addDays(today, -OLD_EVENT_DAYS);
  const skipped: SkipCounts = { recurring: 0, old: 0, cancelled: 0, noUid: 0, invalid: 0 };
  const byUid = new Map<string, ParsedEvent>();

  for (const event of vevents) {
    try {
      if (event.hasProperty("rrule") || event.hasProperty("recurrence-id")) {
        skipped.recurring += 1;
        continue;
      }
      const status = event.getFirstPropertyValue("status");
      if (typeof status === "string" && status.toUpperCase() === "CANCELLED") {
        skipped.cancelled += 1;
        continue;
      }
      const uidValue = event.getFirstPropertyValue("uid");
      const uid = typeof uidValue === "string" ? uidValue.trim() : "";
      if (uid.length === 0 || uid.length > 1000) {
        skipped.noUid += 1;
        continue;
      }
      const dtstart = propertyTime(event, "dtstart");
      if (!dtstart) {
        skipped.invalid += 1;
        continue;
      }
      const start = toUnitDate(dtstart.time, dtstart.tzid, zones, timeZone);

      let end: string;
      const dtend = propertyTime(event, "dtend");
      const duration = event.getFirstPropertyValue("duration");
      if (dtend) {
        end = toUnitDate(dtend.time, dtend.tzid, zones, timeZone);
      } else if (duration instanceof ICAL.Duration) {
        const endTime = dtstart.time.clone();
        endTime.addDuration(duration);
        end = toUnitDate(endTime, dtstart.tzid, zones, timeZone);
      } else {
        end = addDays(start, 1);
      }
      if (end <= start) {
        end = addDays(start, 1);
      }
      if (end < oldBefore) {
        skipped.old += 1;
        continue;
      }
      // Duplicate UIDs: the last one wins.
      byUid.delete(uid);
      byUid.set(uid, { uid, start, end });
    } catch {
      skipped.invalid += 1;
    }
  }

  return { ok: true, events: [...byUid.values()], skipped };
}
