// The busy days calendar of /stay/[unitId]: dates as YYYY-MM-DD strings, arithmetic in UTC so no
// day shifts with the server's time zone.

const DAY_MS = 86_400_000;

const CALENDAR_MONTHS = 6;

type CalendarDay = { date: string; day: number; busy: boolean; past: boolean };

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

// Today's date in UTC: get_public_unit does not return the property's time zone.
export function todayUtc(now: Date): string {
  return now.toISOString().slice(0, 10);
}
