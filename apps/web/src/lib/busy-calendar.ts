// The busy days calendar of /stay/[unitId]: dates as YYYY-MM-DD strings, arithmetic in UTC so no
// day shifts with the server's time zone.

const DAY_MS = 86_400_000;

const CALENDAR_MONTHS = 6;

export type CalendarDay = { date: string; day: number; busy: boolean; past: boolean };

export type CalendarMonth = { label: string; weeks: (CalendarDay | null)[][] };

function parts(date: string): [number, number, number] {
  return date.split("-").map(Number) as [number, number, number];
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// The first day of the month `offset` months after the month of `date`.
function monthStart(date: string, offset: number): number {
  const [year, month] = parts(date);
  return Date.UTC(year, month - 1 + offset, 1);
}

// From today to the first day of the month 6 months later: at most 184 days, inside the 186 days
// public_busy_days allows.
export function busyCalendarRange(today: string): { from: string; to: string } {
  return { from: today, to: isoDate(monthStart(today, CALENDAR_MONTHS)) };
}

const MONTH_LABEL = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

// Monday-first weeks of `months` months from today's month; days before today are past.
export function buildBusyMonths(
  today: string,
  busyDays: string[],
  months = CALENDAR_MONTHS,
): CalendarMonth[] {
  const busy = new Set(busyDays);
  return Array.from({ length: months }, (_, index) => {
    const start = monthStart(today, index);
    const end = monthStart(today, index + 1);
    const cells: (CalendarDay | null)[] = Array.from(
      { length: (new Date(start).getUTCDay() + 6) % 7 },
      () => null,
    );
    for (let ms = start; ms < end; ms += DAY_MS) {
      const date = isoDate(ms);
      cells.push({
        date,
        day: new Date(ms).getUTCDate(),
        busy: busy.has(date),
        past: date < today,
      });
    }
    while (cells.length % 7 !== 0) {
      cells.push(null);
    }
    const weeks: (CalendarDay | null)[][] = [];
    for (let at = 0; at < cells.length; at += 7) {
      weeks.push(cells.slice(at, at + 7));
    }
    return { label: MONTH_LABEL.format(new Date(start)), weeks };
  });
}

const UPDATED_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

// "16 Dec 2026, 09:12 UTC".
export function formatCalendarUpdated(iso: string): string {
  return `${UPDATED_FORMAT.format(new Date(iso))} UTC`;
}

// Today's date in the property's time zone; a zone the runtime's ICU rejects falls back to UTC.
export function todayIn(timeZone: string, now: Date): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export const CALENDAR_UNCONFIRMED_TEXT = "Calendar not confirmed, the host will confirm dates";

// An imported calendar older than this may miss a booking made elsewhere (the agent's
// isCalendarStale uses the same 6 hours).
const UNCONFIRMED_AFTER_MS = 6 * 60 * 60 * 1000;

// A unit with feeds whose calendar never synced, is degraded (some events could not be read) or
// synced over 6 hours ago. A unit without feeds has only the host's own calendar, never unconfirmed.
export function isCalendarUnconfirmed({
  hasFeeds,
  syncedAt,
  degraded,
  now,
}: {
  hasFeeds: boolean;
  syncedAt: string | null;
  degraded: boolean;
  now: Date;
}): boolean {
  if (!hasFeeds) {
    return false;
  }
  if (degraded) {
    return true;
  }
  if (syncedAt === null) {
    return true;
  }
  return now.getTime() - Date.parse(syncedAt) > UNCONFIRMED_AFTER_MS;
}

export const MONTHS_SHOWN_WIDE = 2;
export const MONTHS_SHOWN_NARROW = 1;

// The visible slice of the loaded months: index 0 is the current month, so `<` is disabled there
// and `>` at the last loaded month. A start past the end (the viewport widened) is clamped.
export function monthWindow(
  start: number,
  total: number,
  shown: number,
): { start: number; end: number; canPrev: boolean; canNext: boolean } {
  const first = Math.min(Math.max(0, start), Math.max(0, total - shown));
  const end = Math.min(total, first + shown);
  return { start: first, end, canPrev: first > 0, canNext: end < total };
}
