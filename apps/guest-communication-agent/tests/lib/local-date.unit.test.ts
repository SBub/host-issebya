import { describe, expect, it } from "vitest";
import { addDays, isIsoDate, todayIn, weekdayOf } from "@/lib/local-date";

describe("isIsoDate", () => {
  it("accepts real dates, a leap day included", () => {
    expect(isIsoDate("2026-12-16")).toBe(true);
    expect(isIsoDate("2028-02-29")).toBe(true);
  });

  it("rejects impossible days that V8 would roll over", () => {
    expect(isIsoDate("2026-02-31")).toBe(false);
    expect(isIsoDate("2027-02-29")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
  });

  it("rejects any other form", () => {
    expect(isIsoDate("03/08/2027")).toBe(false);
    expect(isIsoDate("2027-3-8")).toBe(false);
    expect(isIsoDate("2027-03-08T00:00:00Z")).toBe(false);
    expect(isIsoDate("")).toBe(false);
  });
});

describe("todayIn", () => {
  it("gives the local date of the zone, not of UTC", () => {
    const now = new Date("2026-12-16T11:00:00Z");
    expect(todayIn("Europe/Lisbon", now)).toBe("2026-12-16");
    expect(todayIn("Pacific/Kiritimati", now)).toBe("2026-12-17");
    expect(todayIn("Pacific/Pago_Pago", new Date("2026-12-16T05:00:00Z"))).toBe("2026-12-15");
  });
});

describe("addDays", () => {
  it("crosses months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
  });
});

describe("weekdayOf", () => {
  it("names the weekday of a date", () => {
    expect(weekdayOf("2026-12-16")).toBe("Wednesday");
    expect(weekdayOf("2026-12-19")).toBe("Saturday");
    expect(weekdayOf("2028-02-29")).toBe("Tuesday");
  });
});
