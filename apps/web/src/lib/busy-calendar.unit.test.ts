import { describe, expect, it } from "vitest";
import {
  buildBusyMonths,
  busyCalendarRange,
  formatCalendarUpdated,
  isCalendarUnconfirmed,
  monthWindow,
  todayIn,
} from "@/lib/busy-calendar";

function daysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000;
}

describe("busyCalendarRange", () => {
  it("runs from today to the first day of the month six months later", () => {
    expect(busyCalendarRange("2026-12-16")).toEqual({ from: "2026-12-16", to: "2027-06-01" });
    expect(busyCalendarRange("2027-08-31")).toEqual({ from: "2027-08-31", to: "2028-02-01" });
  });

  it("is never longer than the 186 days public_busy_days allows", () => {
    for (const today of [
      "2027-01-31",
      "2027-07-01",
      "2027-08-01",
      "2027-08-31",
      "2028-01-01",
      "2028-02-29",
    ]) {
      const { from, to } = busyCalendarRange(today);
      expect(daysBetween(from, to)).toBeLessThanOrEqual(186);
      expect(daysBetween(from, to)).toBeGreaterThan(0);
    }
  });
});

describe("buildBusyMonths", () => {
  const months = buildBusyMonths("2026-12-16", ["2026-12-20", "2027-02-10", "2027-02-11"]);

  it("gives six months from today's month", () => {
    expect(months.map((month) => month.label)).toEqual([
      "December 2026",
      "January 2027",
      "February 2027",
      "March 2027",
      "April 2027",
      "May 2027",
    ]);
  });

  it("builds Monday-first weeks with leading and trailing blanks", () => {
    const december = months[0];
    // 1 December 2026 is a Tuesday: one blank Monday first.
    expect(december?.weeks[0]?.[0]).toBeNull();
    expect(december?.weeks[0]?.[1]).toMatchObject({ date: "2026-12-01", day: 1 });
    for (const week of december?.weeks ?? []) {
      expect(week).toHaveLength(7);
    }
    expect(december?.weeks.flat().filter((cell) => cell !== null)).toHaveLength(31);
    // 1 February 2027 is a Monday: no leading blank, 28 days in exactly four weeks.
    const february = months[2];
    expect(february?.weeks[0]?.[0]).toMatchObject({ date: "2027-02-01" });
    expect(february?.weeks).toHaveLength(4);
  });

  it("flags busy days and days before today", () => {
    const days = months.flatMap((month) => month.weeks.flat()).filter((cell) => cell !== null);
    expect(days.filter((cell) => cell.busy).map((cell) => cell.date)).toEqual([
      "2026-12-20",
      "2027-02-10",
      "2027-02-11",
    ]);
    expect(days.find((cell) => cell.date === "2026-12-15")?.past).toBe(true);
    expect(days.find((cell) => cell.date === "2026-12-16")?.past).toBe(false);
  });

  it("starts a month on a Sunday after six blanks and handles a leap February", () => {
    // 1 August 2027 is a Sunday.
    const [august] = buildBusyMonths("2027-08-31", []);
    expect(august?.weeks[0]?.slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(august?.weeks[0]?.[6]).toMatchObject({ date: "2027-08-01" });
    const february = buildBusyMonths("2028-02-29", [], 1)[0];
    expect(february?.weeks.flat().filter((cell) => cell !== null)).toHaveLength(29);
    expect(february?.weeks.flat().at(-1) ?? null).toBeNull();
  });
});

describe("formatCalendarUpdated", () => {
  it("formats a time in UTC", () => {
    expect(formatCalendarUpdated("2026-12-16T09:12:00+00:00")).toBe("16 Dec 2026, 09:12 UTC");
    expect(formatCalendarUpdated("2027-01-01T00:05:00+01:00")).toBe("31 Dec 2026, 23:05 UTC");
  });
});

describe("todayIn", () => {
  const now = new Date("2026-12-16T12:00:00Z");

  it("is the date in the property's time zone", () => {
    expect(todayIn("Pacific/Kiritimati", now)).toBe("2026-12-17");
    expect(todayIn("Europe/Lisbon", now)).toBe("2026-12-16");
  });

  it("falls back to the UTC date for a zone the runtime rejects", () => {
    expect(todayIn("Not/A_Zone", new Date("2026-12-16T23:30:00-02:00"))).toBe("2026-12-17");
  });
});

describe("isCalendarUnconfirmed", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();

  it("is false without feeds, even without a sync time", () => {
    expect(isCalendarUnconfirmed({ hasFeeds: false, syncedAt: null, degraded: false, now })).toBe(
      false,
    );
  });

  it("is true with feeds that never synced", () => {
    expect(isCalendarUnconfirmed({ hasFeeds: true, syncedAt: null, degraded: false, now })).toBe(
      true,
    );
  });

  it("is true with feeds synced over 6 hours ago and false within 6 hours", () => {
    expect(
      isCalendarUnconfirmed({ hasFeeds: true, syncedAt: hoursAgo(7), degraded: false, now }),
    ).toBe(true);
    expect(
      isCalendarUnconfirmed({ hasFeeds: true, syncedAt: hoursAgo(1), degraded: false, now }),
    ).toBe(false);
  });

  it("is true with a degraded feed synced an hour ago, false for degraded without feeds", () => {
    expect(
      isCalendarUnconfirmed({ hasFeeds: true, syncedAt: hoursAgo(1), degraded: true, now }),
    ).toBe(true);
    expect(isCalendarUnconfirmed({ hasFeeds: false, syncedAt: null, degraded: true, now })).toBe(
      false,
    );
  });
});

describe("monthWindow", () => {
  it("starts at the current month with < disabled", () => {
    expect(monthWindow(0, 6, 2)).toEqual({ start: 0, end: 2, canPrev: false, canNext: true });
  });

  it("disables > at the last loaded month and clamps past it", () => {
    expect(monthWindow(4, 6, 2)).toEqual({ start: 4, end: 6, canPrev: true, canNext: false });
    expect(monthWindow(5, 6, 2)).toEqual({ start: 4, end: 6, canPrev: true, canNext: false });
    expect(monthWindow(5, 6, 1)).toEqual({ start: 5, end: 6, canPrev: true, canNext: false });
  });

  it("clamps a negative start and disables both with fewer months than shown", () => {
    expect(monthWindow(-1, 6, 2)).toEqual({ start: 0, end: 2, canPrev: false, canNext: true });
    expect(monthWindow(0, 1, 2)).toEqual({ start: 0, end: 1, canPrev: false, canNext: false });
  });
});
