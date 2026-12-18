import ICAL from "ical.js";
import { addDays, isIsoDate, localDate } from "@/lib/local-date";

// Reads an iCalendar file into busy date ranges [start, end) in the unit's timezone. Only the UID
// and the dates leave this module: never a summary or description (guest names live there).

const MAX_EVENTS = 5000;
const OLD_EVENT_DAYS = 30;
const PARSE_ERROR = "The calendar file could not be read.";
// Used when the unit has no check_in_time.
const DEFAULT_CHECK_IN_SECONDS = 15 * 3600;
// The UID suffix of our own export (apps/web/src/lib/ical-export.ts writes it). A host who links
// our export back into the unit would otherwise block every booking's nights with itself;
// sync_blocked_dates refuses these UIDs too.
export const OWN_EXPORT_UID_SUFFIX = "@host-issebya";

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
  own: number;
}

export type ParseResult =
  // invalidUids: UIDs of events counted invalid (and not valid elsewhere in the file), whose
  // previous rows the sync keeps.
  | { ok: true; events: ParsedEvent[]; skipped: SkipCounts; invalidUids: string[] }
  | { ok: false; message: typeof PARSE_ERROR };

type IcalTime = InstanceType<typeof ICAL.Time>;
type IcalComponent = InstanceType<typeof ICAL.Component>;
type IcalTimezone = InstanceType<typeof ICAL.Timezone>;

const DAY_MS = 86_400_000;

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

// The instant of a DATE-TIME value, or null for a DATE value and for a floating time (or a TZID
// that is neither IANA nor defined in the file), whose wall time is read as the unit's local time.
function toUnitInstant(
  time: IcalTime,
  tzid: string | null,
  zones: Map<string, IcalTimezone>,
): number | null {
  if (time.isDate) {
    return null;
  }
  if (time.zone === ICAL.Timezone.utcTimezone) {
    return wallAsUtcMs(time);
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
      return zoned.toUnixTime() * 1000;
    }
    if (isIanaZone(tzid)) {
      return wallToInstant(wallAsUtcMs(time), tzid);
    }
  }
  return null;
}

// The date of a DATE or DATE-TIME value in the unit's timezone.
function toUnitDate(
  time: IcalTime,
  tzid: string | null,
  zones: Map<string, IcalTimezone>,
  timeZone: string,
): string {
  const instant = toUnitInstant(time, tzid, zones);
  return instant === null ? wallDate(time) : localDate(instant, timeZone);
}

// "15:00:00" (Postgres time) to seconds of day; null or unreadable falls back to 15:00.
function checkInSecondsOf(checkInTime: string | null): number {
  const parts = (checkInTime ?? "").split(":");
  if (parts.length < 2 || parts.length > 3 || !parts.every((part) => /^\d{2}$/.test(part))) {
    return DEFAULT_CHECK_IN_SECONDS;
  }
  const [hours, minutes, seconds = 0] = parts.map(Number) as [number, number, number?];
  if (hours > 23 || minutes > 59 || seconds > 59) {
    return DEFAULT_CHECK_IN_SECONDS;
  }
  return hours * 3600 + minutes * 60 + seconds;
}

// The exclusive end date in the unit's timezone. Blocked dates are nights with an exclusive end,
// so the check-out day stays free for the next arrival unless the DATE-TIME end is later than the
// unit's check-in time; only then does it round up to the next day. A DATE end is unchanged.
function toUnitEnd(
  time: IcalTime,
  tzid: string | null,
  zones: Map<string, IcalTimezone>,
  timeZone: string,
  checkInSeconds: number,
): string {
  const date = toUnitDate(time, tzid, zones, timeZone);
  if (time.isDate) {
    return date;
  }
  const instant = toUnitInstant(time, tzid, zones);
  const secondsOfDay =
    instant === null
      ? time.hour * 3600 + time.minute * 60 + time.second
      : ((((instant + zoneOffsetMs(instant, timeZone)) % DAY_MS) + DAY_MS) % DAY_MS) / 1000;
  return secondsOfDay > checkInSeconds ? addDays(date, 1) : date;
}

const WALL_DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const WALL_TIME = /^T(\d{2}):(\d{2}):(\d{2})/;

// LANDMINE: ical.js silently rolls an impossible value over (20271345 becomes 2028-02-14), so the
// check runs on the raw jCal string ("2027-13-45"), never on the parsed ICAL.Time.
function isValidWallValue(raw: unknown): boolean {
  if (typeof raw !== "string") {
    return false;
  }
  const match = WALL_DATE.exec(raw);
  if (!match) {
    return false;
  }
  const [year, month, day] = [match[1], match[2], match[3]].map(Number) as [number, number, number];
  if (year < 1 || month < 1 || month > 12) {
    return false;
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) {
    return false;
  }
  const rest = raw.slice(match[0].length);
  if (rest === "") {
    return true;
  }
  const time = WALL_TIME.exec(rest);
  // 60 is a leap second.
  return time !== null && Number(time[1]) <= 23 && Number(time[2]) <= 60 && Number(time[3]) <= 60;
}

function propertyTime(
  event: IcalComponent,
  name: "dtstart" | "dtend",
): { time: IcalTime; tzid: string | null } | null {
  const property = event.getFirstProperty(name);
  if (!property) {
    return null;
  }
  const raw: unknown = (property.jCal as unknown[])[3];
  const value = property.getFirstValue();
  if (!(value instanceof ICAL.Time) || !isValidWallValue(raw)) {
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
  { timeZone, today, checkInTime }: { timeZone: string; today: string; checkInTime: string | null },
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
  const skipped: SkipCounts = {
    recurring: 0,
    old: 0,
    cancelled: 0,
    noUid: 0,
    invalid: 0,
    own: 0,
  };
  const byUid = new Map<string, ParsedEvent>();
  const invalid = new Set<string>();
  const checkInSeconds = checkInSecondsOf(checkInTime);

  for (const event of vevents) {
    let uid: string | null = null;
    let missingUid = false;
    // An event without a readable UID (missing, or not read yet because reading threw) counts as
    // noUid, so the apply marks the feed degraded; it still has its dates read, so an old one
    // counts as old.
    const countInvalid = () => {
      if (missingUid || uid === null) {
        skipped.noUid += 1;
        return;
      }
      skipped.invalid += 1;
      invalid.add(uid);
    };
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
      const uidText = typeof uidValue === "string" ? uidValue.trim() : "";
      missingUid = uidText.length === 0 || uidText.length > 1000;
      if (!missingUid) {
        uid = uidText;
      }
      if (uidText.endsWith(OWN_EXPORT_UID_SUFFIX)) {
        skipped.own += 1;
        continue;
      }
      const dtstart = propertyTime(event, "dtstart");
      if (!dtstart) {
        countInvalid();
        continue;
      }
      const start = toUnitDate(dtstart.time, dtstart.tzid, zones, timeZone);

      let end: string;
      const dtend = propertyTime(event, "dtend");
      const duration = event.getFirstPropertyValue("duration");
      if (!dtend && event.hasProperty("dtend")) {
        countInvalid();
        continue;
      }
      if (dtend) {
        end = toUnitEnd(dtend.time, dtend.tzid, zones, timeZone, checkInSeconds);
      } else if (duration instanceof ICAL.Duration) {
        const endTime = dtstart.time.clone();
        endTime.addDuration(duration);
        end = toUnitEnd(endTime, dtstart.tzid, zones, timeZone, checkInSeconds);
      } else {
        end = addDays(start, 1);
      }
      if (!isIsoDate(start) || !isIsoDate(end)) {
        countInvalid();
        continue;
      }
      if (end <= start) {
        end = addDays(start, 1);
      }
      if (end < oldBefore) {
        skipped.old += 1;
        continue;
      }
      if (missingUid) {
        skipped.noUid += 1;
        continue;
      }
      // Duplicate UIDs: the last one wins.
      byUid.delete(uidText);
      byUid.set(uidText, { uid: uidText, start, end });
    } catch {
      countInvalid();
    }
  }

  // A valid duplicate of an invalid event wins: its dates are applied, not kept.
  const invalidUids = [...invalid].filter((uid) => !byUid.has(uid));
  return { ok: true, events: [...byUid.values()], skipped, invalidUids };
}
