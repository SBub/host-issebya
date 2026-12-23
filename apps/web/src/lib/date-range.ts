// The booking card's date picker: which days a guest may pick. A stay is the half-open range
// [check-in, checkout): every night in it must be free, and the checkout day itself may be the
// first night of someone else's stay. Dates are YYYY-MM-DD strings, so they compare as text.

export type DayState = { date: string; busy: boolean; past: boolean };

// A check-in day must be free and not in the past.
export function canCheckIn(day: DayState): boolean {
  return !day.busy && !day.past;
}

// The latest allowed checkout for a check-in: the first busy day after it (that night is taken,
// but the morning is free), or null when no busy day follows in the loaded range.
export function latestCheckout(from: string, busyDays: string[]): string | null {
  let first: string | null = null;
  for (const day of busyDays) {
    if (day > from && (first === null || day < first)) {
      first = day;
    }
  }
  return first;
}

export function canCheckOut(date: string, from: string, busyDays: string[]): boolean {
  if (date <= from) {
    return false;
  }
  const limit = latestCheckout(from, busyDays);
  return limit === null || date <= limit;
}

// One click in the picker. No check-in yet, or both dates set: the click starts a new range (if the
// day can be a check-in). With only a check-in: a valid checkout completes the range, an earlier
// free day moves the check-in, anything else is ignored.
export function pickDay(
  range: { from: string; to: string },
  day: DayState,
  busyDays: string[],
): { from: string; to: string } {
  if (!range.from || range.to) {
    return canCheckIn(day) ? { from: day.date, to: "" } : range;
  }
  if (canCheckOut(day.date, range.from, busyDays)) {
    return { from: range.from, to: day.date };
  }
  if (canCheckIn(day)) {
    return { from: day.date, to: "" };
  }
  return range;
}

export function nightsBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
