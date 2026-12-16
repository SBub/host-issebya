import { describe, expect, it } from "vitest";
import { periodStart, usageMessage, usageState } from "@/lib/usage";

describe("periodStart", () => {
  it("is the first day of the month in UTC", () => {
    expect(periodStart(new Date("2026-12-16T10:00:00Z"))).toBe("2026-12-01");
    expect(periodStart(new Date("2026-12-31T23:30:00-02:00"))).toBe("2027-01-01");
    expect(periodStart(new Date("2027-01-01T00:30:00+02:00"))).toBe("2026-12-01");
  });
});

describe("usageState", () => {
  const pro = { included: 500, overagePercent: 10 };

  it.each([
    [0, "ok"],
    [399, "ok"],
    [400, "warning"],
    [500, "warning"],
    [501, "overage"],
    [549, "overage"],
    [550, "limit"],
  ] as const)("at %i of 500 is %s", (used, level) => {
    expect(usageState({ used, ...pro }).level).toBe(level);
  });

  it("caps the bar at 100 percent and computes the limit like reserve_reply", () => {
    expect(usageState({ used: 550, ...pro })).toEqual({
      used: 550,
      included: 500,
      limit: 550,
      percent: 100,
      level: "limit",
    });
    expect(usageState({ used: 3, included: 2, overagePercent: 10 }).limit).toBe(3);
  });

  it("is none when the plan includes no replies", () => {
    expect(usageState({ used: 0, included: 0, overagePercent: 10 })).toMatchObject({
      level: "none",
      percent: 0,
      limit: 0,
    });
  });
});

describe("usageMessage", () => {
  it("says nothing below 80 percent and explains every other level", () => {
    expect(usageMessage(usageState({ used: 10, included: 500, overagePercent: 10 }))).toBeNull();
    expect(usageMessage(usageState({ used: 400, included: 500, overagePercent: 10 }))).toBe(
      "You have used 80 percent of this month's replies.",
    );
    expect(usageMessage(usageState({ used: 520, included: 500, overagePercent: 10 }))).toMatch(
      /all included replies/,
    );
    expect(usageMessage(usageState({ used: 550, included: 500, overagePercent: 10 }))).toMatch(
      /reply personally/,
    );
    expect(usageMessage(usageState({ used: 0, included: 0, overagePercent: 10 }))).toBe(
      "Your plan includes no AI replies.",
    );
  });
});
