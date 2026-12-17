import { describe, expect, it, vi } from "vitest";
import type { AgentStore, AvailabilityResult } from "@/tenant-agent/agent-db";
import {
  formatAvailability,
  INVALID_DATES_TEXT,
  isCalendarStale,
  isDefiniteAvailability,
  runCheckAvailability,
  STALE_CALENDAR_TEXT,
  stayErrorText,
} from "@/tenant-agent/availability-tool";
import { memoizingStep } from "./memoizing-step";

const traceAnchor = { traceId: "0".repeat(32), spanId: "0".repeat(16) };
const NOW = new Date("2026-12-16T10:00:00Z");
const STAY = { checkIn: "2027-02-03", checkOut: "2027-02-06" };

const FRESH: AvailabilityResult = {
  ok: true,
  available: true,
  overlapping: [],
  calendarSyncedAt: "2026-12-16T08:00:00Z",
  feedCount: 1,
  calendarDegraded: false,
};

function harness(result: AvailabilityResult = FRESH) {
  const checkAvailability = vi.fn(async () => result);
  const store = { checkAvailability } as unknown as AgentStore;
  const run = (input: unknown) =>
    runCheckAvailability({
      input,
      step: memoizingStep().step,
      stepId: "tool-0-0",
      traceAnchor,
      attributes: {},
      now: NOW,
      deps: { store },
    });
  return { run, checkAvailability };
}

function syncedAgo(ms: number): string {
  return new Date(NOW.getTime() - ms).toISOString();
}

describe("runCheckAvailability", () => {
  it("passes only the parsed dates to the store and ignores a unit id from the model", async () => {
    const h = harness();
    const text = await h.run({ ...STAY, unitId: "00000000-0000-0000-0002-00000000000b" });
    expect(h.checkAvailability).toHaveBeenCalledTimes(1);
    expect(h.checkAvailability).toHaveBeenCalledWith("2027-02-03", "2027-02-06");
    expect(text).toContain("Available: check-in 2027-02-03, check-out 2027-02-06 (3 nights)");
  });

  it.each([
    [{ checkIn: "2027-02-30", checkOut: "2027-03-02" }],
    [{ checkIn: "03/02/2027", checkOut: "2027-02-06" }],
    [{ checkIn: "2027-02-03" }],
    ["3 to 6 February"],
  ])("refuses %j without a store call", async (input) => {
    const h = harness();
    expect(await h.run(input)).toBe(INVALID_DATES_TEXT);
    expect(h.checkAvailability).not.toHaveBeenCalled();
  });
});

describe("isCalendarStale", () => {
  const HOUR = 60 * 60 * 1000;
  const MINUTE = 60 * 1000;

  it("is stale while a feed never succeeded", () => {
    expect(
      isCalendarStale({ calendarSyncedAt: null, feedCount: 2, calendarDegraded: false }, NOW),
    ).toBe(true);
  });

  it("is stale 6 hours and 1 minute after the oldest success, fresh at 5 hours 59 minutes", () => {
    expect(
      isCalendarStale(
        { calendarSyncedAt: syncedAgo(6 * HOUR + MINUTE), feedCount: 1, calendarDegraded: false },
        NOW,
      ),
    ).toBe(true);
    expect(
      isCalendarStale(
        {
          calendarSyncedAt: syncedAgo(5 * HOUR + 59 * MINUTE),
          feedCount: 1,
          calendarDegraded: false,
        },
        NOW,
      ),
    ).toBe(false);
  });

  it("is stale when a feed is degraded, even right after a sync", () => {
    expect(
      isCalendarStale(
        { calendarSyncedAt: syncedAgo(MINUTE), feedCount: 1, calendarDegraded: true },
        NOW,
      ),
    ).toBe(true);
    expect(
      isCalendarStale(
        { calendarSyncedAt: syncedAgo(MINUTE), feedCount: 1, calendarDegraded: false },
        NOW,
      ),
    ).toBe(false);
  });

  it("is never stale for a unit without feeds", () => {
    expect(
      isCalendarStale({ calendarSyncedAt: null, feedCount: 0, calendarDegraded: false }, NOW),
    ).toBe(false);
  });
});

describe("formatAvailability", () => {
  it("says available with the exact dates and that the host confirms", () => {
    const text = formatAvailability(STAY, FRESH, NOW);
    expect(text).toContain("Available: check-in 2027-02-03, check-out 2027-02-06 (3 nights).");
    expect(text).toContain("The host confirms every booking: do not promise the dates.");
  });

  it("lists the busy nights with the first free day and asks for other dates", () => {
    const text = formatAvailability(
      STAY,
      { ...FRESH, available: false, overlapping: [{ start: "2027-02-04", end: "2027-02-06" }] },
      NOW,
    );
    expect(text).toContain("Not available");
    expect(text).toContain("2027-02-04 to 2027-02-05 (free again from 2027-02-06)");
    expect(text).toContain("suggest other dates");
  });

  it("gives the end of an unclipped busy run that continues past the stay as the first free day", () => {
    const text = formatAvailability(
      { checkIn: "2027-01-05", checkOut: "2027-01-06" },
      { ...FRESH, available: false, overlapping: [{ start: "2027-01-04", end: "2027-01-08" }] },
      NOW,
    );
    expect(text).toContain("2027-01-04 to 2027-01-07 (free again from 2027-01-08)");
  });

  it("gives the stale text instead of the answer, naming escalate_to_host", () => {
    for (const result of [
      { ...FRESH, calendarSyncedAt: null },
      { ...FRESH, available: false, calendarSyncedAt: syncedAgo(7 * 60 * 60 * 1000) },
    ]) {
      const text = formatAvailability(STAY, result, NOW);
      expect(text).toBe(STALE_CALENDAR_TEXT);
    }
    expect(STALE_CALENDAR_TEXT).toContain("escalate_to_host");
    expect(STALE_CALENDAR_TEXT).not.toMatch(/Available:|Not available/);
  });

  it("gives the stale text for a recently synced, available but degraded calendar", () => {
    const text = formatAvailability(STAY, { ...FRESH, calendarDegraded: true }, NOW);
    expect(text).toBe(STALE_CALENDAR_TEXT);
    expect(STALE_CALENDAR_TEXT).toContain("could not be read");
  });

  it("turns each error code into an instruction", () => {
    const format = (error: Extract<AvailabilityResult, { ok: false }>["error"]) =>
      formatAvailability(STAY, { ok: false, error }, NOW);
    expect(format("in_the_past")).toContain("Ask the guest for dates from today on.");
    expect(format("too_far_ahead")).toContain("only up to 365 days ahead");
    expect(format("check_out_not_after_check_in")).toContain(
      "Ask the guest for a check-out date after the check-in date.",
    );
    expect(format("invalid_dates")).toBe(INVALID_DATES_TEXT);
  });
});

describe("isDefiniteAvailability", () => {
  it("accepts the calendar's own answers for a stay", () => {
    const busy: AvailabilityResult = {
      ...FRESH,
      available: false,
      overlapping: [{ start: "2027-02-01", end: "2027-02-10" }],
    };
    expect(isDefiniteAvailability(formatAvailability(STAY, FRESH, NOW))).toBe(true);
    expect(isDefiniteAvailability(formatAvailability(STAY, busy, NOW))).toBe(true);
    expect(isDefiniteAvailability(stayErrorText("in_the_past"))).toBe(true);
    expect(isDefiniteAvailability(stayErrorText("too_far_ahead"))).toBe(true);
  });

  it("rejects results that confirm nothing", () => {
    expect(isDefiniteAvailability(STALE_CALENDAR_TEXT)).toBe(false);
    expect(isDefiniteAvailability(INVALID_DATES_TEXT)).toBe(false);
    expect(isDefiniteAvailability(stayErrorText("check_out_not_after_check_in"))).toBe(false);
  });
});
