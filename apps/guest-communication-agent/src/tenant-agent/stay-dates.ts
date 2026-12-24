import { z } from "zod";
import { addDays, isIsoDate, todayIn, weekdayOf } from "@/lib/local-date";

// The dates of a requested stay as the model passes them to check_availability and get_quote. Any
// other key (a unit id) is stripped by the schema and never read: the unit is the conversation's.

const isoDate = z.string().trim().refine(isIsoDate, { message: "expected a YYYY-MM-DD date" });

export const stayDatesSchema = z.object({ checkIn: isoDate, checkOut: isoDate });

export type StayDates = z.infer<typeof stayDatesSchema>;

// Today and the next days with weekday names in the property's time zone, for the prompt: the
// model resolves "next weekend" against this table instead of guessing the calendar.
export function buildDateTable(timeZone: string, now: Date, days = 14): string {
  const today = todayIn(timeZone, now);
  const lines = [`Today: ${weekdayOf(today)} ${today}`];
  for (let offset = 1; offset <= days; offset += 1) {
    const date = addDays(today, offset);
    lines.push(`${weekdayOf(date)} ${date}`);
  }
  return lines.join("\n");
}
