import { readFileSync } from "node:fs";
import path from "node:path";
import ICAL from "ical.js";
import { describe, expect, it, vi } from "vitest";
import { parseFeed } from "@/ical/parse-feed";
import { addDays } from "@/lib/local-date";

function fixture(name: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a fixture name of this test
  return readFileSync(path.join(__dirname, "fixtures", name), "utf8");
}

const LISBON = { timeZone: "Europe/Lisbon", today: "2026-12-16", checkInTime: null };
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
    // An end rounds up to the next day only when it is later than check-in (15:00 by default).
    expect(result.events).toEqual([
      // Ends 00:30 on the 12th: the 12th is free from check-in.
      { uid: "tzid-custom", start: "2027-07-10", end: "2027-07-12" },
      // 20:00 in New York is 01:00 the next day in Lisbon; 11:00 on the 3rd is 16:00 there, later
      // than check-in, so the 3rd is busy.
      { uid: "tzid-iana", start: "2027-03-02", end: "2027-03-04" },
      // Ends 10:00 on the 2nd: the 2nd is free.
      { uid: "floating", start: "2027-04-01", end: "2027-04-02" },
    ]);
  });

  it("converts UTC date-times to the unit's timezone", () => {
    // 10:00Z on the 3rd is 11:00 in Lisbon and 10:00 in UTC, before check-in in both zones.
    expect(parseOk("date-time-utc.ics").events).toEqual([
      { uid: "utc-1", start: "2027-08-02", end: "2027-08-03" },
    ]);
    expect(parseOk("date-time-utc.ics", { ...LISBON, timeZone: "UTC" }).events).toEqual([
      { uid: "utc-1", start: "2027-08-01", end: "2027-08-03" },
    ]);
  });

  it("rounds a date-time end up only when it is later than the check-in time", () => {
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
    const events = (
      text: string,
      timeZone = "Europe/Lisbon",
      checkInTime: string | null = null,
    ) => {
      const result = parseFeed(text, { timeZone, today: "2026-12-16", checkInTime });
      return result.ok ? result.events : null;
    };
    const lisbon = (end: string, checkInTime: string | null = null) =>
      events(
        calendar(";TZID=Europe/Lisbon:20270110T160000", `;TZID=Europe/Lisbon:${end}`),
        "Europe/Lisbon",
        checkInTime,
      );
    // A morning check-out leaves the 12th free for the next arrival.
    expect(lisbon("20270112T110000")).toEqual([
      { uid: "dt", start: "2027-01-10", end: "2027-01-12" },
    ]);
    // Exactly the check-in time (15:00 when the unit has none).
    expect(lisbon("20270112T150000")).toEqual([
      { uid: "dt", start: "2027-01-10", end: "2027-01-12" },
    ]);
    expect(lisbon("20270112T180000")).toEqual([
      { uid: "dt", start: "2027-01-10", end: "2027-01-13" },
    ]);
    expect(lisbon("20270112T000000")).toEqual([
      { uid: "dt", start: "2027-01-10", end: "2027-01-12" },
    ]);
    // The unit's own check-in time: 11:00 is later than 10:00.
    expect(lisbon("20270112T110000", "10:00:00")).toEqual([
      { uid: "dt", start: "2027-01-10", end: "2027-01-13" },
    ]);
    // Berlin is UTC+1 in winter: 15:00 UTC is 16:00 local.
    expect(events(calendar(":20270110T150000Z", ":20270112T150000Z"), "Europe/Berlin")).toEqual([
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
      invalidUids: ["bad-start", "bad-end"],
    });
  });

  it("does not report an invalid UID that also has a valid event", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:dup",
      "DTSTART;VALUE=DATE:20271345",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:dup",
      "DTSTART;VALUE=DATE:20270110",
      "DTEND;VALUE=DATE:20270112",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(parseFeed(text, LISBON)).toEqual({
      ok: true,
      events: [{ uid: "dup", start: "2027-01-10", end: "2027-01-12" }],
      skipped: { ...NONE, invalid: 1 },
      invalidUids: [],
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

  it("reads our own export's events like any other: the database decides per unit", () => {
    const result = parseOk("own-export.ics");
    expect(result.events).toEqual([
      {
        uid: "booking-00000000-0000-0000-000c-000000000001@host-issebya",
        start: "2027-07-02",
        end: "2027-07-06",
      },
      { uid: "echo-a@airbnb.com", start: "2027-07-02", end: "2027-07-06" },
    ]);
    expect(result.skipped).toEqual({ ...NONE, invalid: 1 });
    expect(result.invalidUids).toEqual([
      "booking-00000000-0000-0000-000c-000000000002@host-issebya",
    ]);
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

  it("counts a blank or overlong UID as noUid, never as an event or an invalid UID", () => {
    const calendar = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      `UID:${"x".repeat(1001)}`,
      "DTSTART;VALUE=DATE:20270102",
      "DTEND;VALUE=DATE:20270105",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:   ",
      "DTSTART;VALUE=DATE:20270110",
      "DTEND;VALUE=DATE:20270112",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:readable",
      "DTSTART;VALUE=DATE:20270120",
      "DTEND;VALUE=DATE:20270122",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const result = parseFeed(calendar, LISBON);
    if (!result.ok) {
      throw new Error("expected the calendar to parse");
    }
    expect(result.events.map((e) => e.uid)).toEqual(["readable"]);
    expect(result.invalidUids).toEqual([]);
    expect(result.skipped).toEqual({ ...NONE, noUid: 2 });
  });

  it("counts an old event without a UID as old, never as noUid", () => {
    const calendar = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20240301",
      "DTEND;VALUE=DATE:20240305",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:   ",
      "DTSTART;VALUE=DATE:20240610",
      "DTEND;VALUE=DATE:20240612",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:readable",
      "DTSTART;VALUE=DATE:20270120",
      "DTEND;VALUE=DATE:20270122",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const result = parseFeed(calendar, LISBON);
    if (!result.ok) {
      throw new Error("expected the calendar to parse");
    }
    expect(result.events.map((e) => e.uid)).toEqual(["readable"]);
    expect(result.invalidUids).toEqual([]);
    expect(result.skipped).toEqual({ ...NONE, old: 2 });
  });

  it("counts a recent event without a UID, or without a UID and a start, as noUid", () => {
    const calendar = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20270110",
      "DTEND;VALUE=DATE:20270112",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "DTEND;VALUE=DATE:20270118",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const result = parseFeed(calendar, LISBON);
    if (!result.ok) {
      throw new Error("expected the calendar to parse");
    }
    expect(result.events).toEqual([]);
    expect(result.invalidUids).toEqual([]);
    expect(result.skipped).toEqual({ ...NONE, noUid: 2 });
  });

  it("counts an event that throws before its UID is read as noUid", () => {
    const calendar = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:ok",
      "DTSTART;VALUE=DATE:20270110",
      "DTEND;VALUE=DATE:20270112",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:boom",
      "DTSTART;VALUE=DATE:20270120",
      "DTEND;VALUE=DATE:20270122",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const original = ICAL.Component.prototype.hasProperty;
    const spy = vi.spyOn(ICAL.Component.prototype, "hasProperty").mockImplementation(function (
      this: ICAL.Component,
      name: string,
    ) {
      if (this.getFirstPropertyValue("uid") === "boom") {
        throw new Error("unreadable event");
      }
      return original.call(this, name);
    });
    try {
      const result = parseFeed(calendar, LISBON);
      if (!result.ok) {
        throw new Error("expected the calendar to parse");
      }
      expect(result.events.map((e) => e.uid)).toEqual(["ok"]);
      expect(result.invalidUids).toEqual([]);
      expect(result.skipped).toEqual({ ...NONE, noUid: 1 });
    } finally {
      spy.mockRestore();
    }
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
    expect(parseOk("empty.ics")).toEqual({
      ok: true,
      events: [],
      skipped: NONE,
      invalidUids: [],
    });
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
