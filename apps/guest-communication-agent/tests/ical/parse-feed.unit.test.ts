import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseFeed } from "@/ical/parse-feed";
import { addDays } from "@/lib/local-date";

function fixture(name: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixture name of this test
  return readFileSync(path.join(__dirname, "fixtures", name), "utf8");
}

const LISBON = { timeZone: "Europe/Lisbon", today: "2026-12-16" };
const NONE = { recurring: 0, old: 0, cancelled: 0, noUid: 0, invalid: 0 };

function parseOk(name: string, options = LISBON) {
  const result = parseFeed(fixture(name), options);
  if (!result.ok) {
    throw new Error(`expected ${name} to parse`);
  }
  return result;
}

describe("parseFeed", () => {
  it("reads Airbnb all-day events with an exclusive end", () => {
    const result = parseOk("all-day.ics");
    expect(result.events).toEqual([
      { uid: "1418fb94e984-aaaa@airbnb.com", start: "2027-01-02", end: "2027-01-05" },
      { uid: "1418fb94e984-bbbb@airbnb.com", start: "2027-01-15", end: "2027-01-20" },
    ]);
    expect(result.skipped).toEqual(NONE);
  });

  it("returns only uid, start and end, never a summary or description", () => {
    const result = parseOk("all-day.ics");
    for (const event of result.events) {
      expect(Object.keys(event).sort()).toEqual(["end", "start", "uid"]);
    }
    expect(JSON.stringify(result)).not.toContain("Reserved");
    expect(JSON.stringify(result)).not.toContain("1234");
  });

  it("converts date-times with a TZID (file VTIMEZONE or IANA) and floating times", () => {
    const result = parseOk("date-time-tzid.ics");
    // Every end has a time of day after local midnight, so it rounds up to the next day.
    expect(result.events).toEqual([
      // Ends 00:30 on the 12th: the 12th is busy.
      { uid: "tzid-custom", start: "2027-07-10", end: "2027-07-13" },
      // 20:00 in New York is 01:00 the next day in Lisbon; 11:00 on the 3rd is 16:00 there.
      { uid: "tzid-iana", start: "2027-03-02", end: "2027-03-04" },
      { uid: "floating", start: "2027-04-01", end: "2027-04-03" },
    ]);
  });

  it("converts UTC date-times to the unit's timezone", () => {
    // 10:00Z on the 3rd is after midnight in both zones, so the 3rd is busy.
    expect(parseOk("date-time-utc.ics").events).toEqual([
      { uid: "utc-1", start: "2027-08-02", end: "2027-08-04" },
    ]);
    expect(parseOk("date-time-utc.ics", { timeZone: "UTC", today: "2026-12-16" }).events).toEqual([
      { uid: "utc-1", start: "2027-08-01", end: "2027-08-04" },
    ]);
  });

  it("rounds a date-time end after midnight up to the next day", () => {
    const calendar = (start: string, end: string) =>
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:dt",
        `DTSTART${start}`,
        `DTEND${end}`,
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");
    const events = (text: string, timeZone = "Europe/Lisbon") => {
      const result = parseFeed(text, { timeZone, today: "2026-12-16" });
      return result.ok ? result.events : null;
    };
    expect(
      events(
        calendar(";TZID=Europe/Lisbon:20270110T150000", ";TZID=Europe/Lisbon:20270112T180000"),
      ),
    ).toEqual([{ uid: "dt", start: "2027-01-10", end: "2027-01-13" }]);
    expect(
      events(
        calendar(";TZID=Europe/Lisbon:20270110T150000", ";TZID=Europe/Lisbon:20270112T000000"),
      ),
    ).toEqual([{ uid: "dt", start: "2027-01-10", end: "2027-01-12" }]);
    // Lisbon is UTC+0 in winter: midnight UTC is local midnight.
    expect(events(calendar(":20270110T150000Z", ":20270112T000000Z"))).toEqual([
      { uid: "dt", start: "2027-01-10", end: "2027-01-12" },
    ]);
    // Berlin is UTC+1 in winter: midnight UTC is 01:00 local.
    expect(events(calendar(":20270110T150000Z", ":20270112T000000Z"), "Europe/Berlin")).toEqual([
      { uid: "dt", start: "2027-01-10", end: "2027-01-13" },
    ]);
  });

  it("counts an event with an impossible date as invalid", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:good",
      "DTSTART;VALUE=DATE:20270110",
      "DTEND;VALUE=DATE:20270112",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:bad-start",
      "DTSTART;VALUE=DATE:20271345",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:bad-end",
      "DTSTART;VALUE=DATE:20270225",
      "DTEND;VALUE=DATE:20270230",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const result = parseFeed(text, LISBON);
    expect(result).toEqual({
      ok: true,
      events: [{ uid: "good", start: "2027-01-10", end: "2027-01-12" }],
      skipped: { ...NONE, invalid: 2 },
    });
  });

  it("uses DURATION, else one day, and never an end before the start", () => {
    expect(parseOk("missing-dtend.ics").events).toEqual([
      { uid: "no-end", start: "2027-09-01", end: "2027-09-02" },
      { uid: "duration", start: "2027-09-10", end: "2027-09-13" },
      { uid: "end-before-start", start: "2027-09-20", end: "2027-09-21" },
    ]);
  });

  it("skips recurring events and their overrides", () => {
    const result = parseOk("rrule.ics");
    expect(result.events).toEqual([{ uid: "single", start: "2027-02-01", end: "2027-02-03" }]);
    expect(result.skipped).toEqual({ ...NONE, recurring: 2 });
  });

  it("skips events that ended more than 30 days ago", () => {
    const result = parseOk("old-and-new.ics");
    expect(result.events.map((e) => e.uid)).toEqual(["recent-past", "future"]);
    expect(result.skipped).toEqual({ ...NONE, old: 1 });
  });

  it("skips cancelled events", () => {
    const result = parseOk("cancelled.ics");
    expect(result.events.map((e) => e.uid)).toEqual(["confirmed"]);
    expect(result.skipped).toEqual({ ...NONE, cancelled: 1 });
  });

  it("skips events without a UID or without a start", () => {
    const result = parseOk("no-uid.ics");
    expect(result.events.map((e) => e.uid)).toEqual(["with-uid"]);
    expect(result.skipped).toEqual({ ...NONE, noUid: 1, invalid: 1 });
  });

  it("keeps the last of duplicate UIDs", () => {
    expect(parseOk("duplicate-uid.ics").events).toEqual([
      { uid: "other", start: "2027-06-05", end: "2027-06-06" },
      { uid: "dup", start: "2027-06-10", end: "2027-06-14" },
    ]);
  });

  it("reads Booking.com closed dates", () => {
    expect(parseOk("booking-like.ics").events).toEqual([
      { uid: "booking-a@booking.com", start: "2027-07-02", end: "2027-07-06" },
      { uid: "booking-b@booking.com", start: "2027-07-20", end: "2027-07-21" },
    ]);
  });

  it("reads a calendar without events as empty", () => {
    expect(parseOk("empty.ics")).toEqual({ ok: true, events: [], skipped: NONE });
  });

  it("refuses a file that is not iCalendar", () => {
    expect(parseFeed(fixture("broken.ics"), LISBON)).toEqual({
      ok: false,
      message: "The calendar file could not be read.",
    });
    expect(parseFeed("", LISBON).ok).toBe(false);
    expect(parseFeed("BEGIN:VEVENT\nUID:x\nEND:VEVENT", LISBON).ok).toBe(false);
  });

  it("refuses more than 5,000 events", () => {
    const event = "BEGIN:VEVENT\nUID:x\nDTSTART;VALUE=DATE:20270101\nEND:VEVENT\n";
    const text = `BEGIN:VCALENDAR\nVERSION:2.0\n${event.repeat(5001)}END:VCALENDAR\n`;
    expect(parseFeed(text, LISBON).ok).toBe(false);
  });
});

describe("addDays", () => {
  it("crosses month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
  });
});
