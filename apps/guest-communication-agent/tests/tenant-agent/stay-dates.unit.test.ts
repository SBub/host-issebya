import { describe, expect, it } from "vitest";
import { buildDateTable, stayDatesSchema } from "@/tenant-agent/stay-dates";

describe("buildDateTable", () => {
  it("starts with today in the property's time zone and lists the next 14 days", () => {
    const table = buildDateTable("Europe/Lisbon", new Date("2026-12-16T10:00:00Z")).split("\n");
    expect(table[0]).toBe("Today: Wednesday 2026-12-16");
    expect(table).toContain("Saturday 2026-12-19");
    expect(table).toContain("Sunday 2026-12-20");
    expect(table).toHaveLength(15);
    expect(table.at(-1)).toBe("Wednesday 2026-12-30");
  });

  it("is already tomorrow east of the date line", () => {
    const table = buildDateTable("Pacific/Kiritimati", new Date("2026-12-16T11:00:00Z"), 2);
    expect(table).toBe("Today: Thursday 2026-12-17\nFriday 2026-12-18\nSaturday 2026-12-19");
  });
});

describe("stayDatesSchema", () => {
  it("accepts two ISO dates and strips any other key", () => {
    const parsed = stayDatesSchema.parse({
      checkIn: "2027-03-08",
      checkOut: "2027-03-10",
      unitId: "00000000-0000-0000-0002-00000000000b",
    });
    expect(parsed).toEqual({ checkIn: "2027-03-08", checkOut: "2027-03-10" });
  });

  it.each([
    [{ checkIn: "2026-02-31", checkOut: "2026-03-02" }],
    [{ checkIn: "03/08/2027", checkOut: "2027-03-10" }],
    [{ checkIn: "2027-03-08" }],
    [{}],
  ])("rejects %j", (input) => {
    expect(stayDatesSchema.safeParse(input).success).toBe(false);
  });
});
