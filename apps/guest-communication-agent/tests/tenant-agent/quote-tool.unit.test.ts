import { describe, expect, it, vi } from "vitest";
import type { AgentStore, AvailabilityResult, QuoteResult } from "@/tenant-agent/agent-db";
import { STALE_CALENDAR_TEXT, stayErrorText } from "@/tenant-agent/availability-tool";
import { BOOKING_LINK_NOTE } from "@/tenant-agent/booking-link";
import {
  BOOKING_HORIZON_TEXT,
  formatQuote,
  INVALID_QUOTE_INPUT_TEXT,
  NOT_A_BOOKING_TEXT,
  QUOTE_NOT_AVAILABLE_TEXT,
  runGetQuote,
} from "@/tenant-agent/quote-tool";
import { memoizingStep } from "./memoizing-step";

const traceAnchor = { traceId: "0".repeat(32), spanId: "0".repeat(16) };
const INPUT = { checkIn: "2027-02-03", checkOut: "2027-02-06", guests: 2 };
const NOW = new Date("2026-12-16T10:00:00Z");
const HOUR_MS = 60 * 60 * 1000;

function syncedAgo(ms: number): string {
  return new Date(NOW.getTime() - ms).toISOString();
}

const FREE: AvailabilityResult = {
  ok: true,
  available: true,
  overlapping: [],
  calendarSyncedAt: NOW.toISOString(),
  feedCount: 1,
  calendarDegraded: false,
};

function quote(priceCents: number, currency = "EUR"): QuoteResult {
  const nightly = ["2027-02-03", "2027-02-04", "2027-02-05"].map((date) => ({
    date,
    priceCents,
    period: null,
  }));
  return { ok: true, nights: 3, nightly, totalCents: priceCents * 3, currency };
}

const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const LINK_BASE = "https://book.example.test";

function harness(
  result: QuoteResult = quote(10000),
  availability: AvailabilityResult = FREE,
  booking: { base: string | null; bookable: boolean; horizon?: string } = {
    base: null,
    bookable: true,
  },
) {
  const quoteStay = vi.fn(async () => result);
  const checkAvailability = vi.fn(async () => availability);
  const unitBookable = vi.fn(async () => ({ unitId: UNIT_ID, bookable: booking.bookable }));
  const bookingHorizon = vi.fn(async () => booking.horizon ?? "2027-03-16");
  const store = {
    quoteStay,
    checkAvailability,
    unitBookable,
    bookingHorizon,
  } as unknown as AgentStore;
  const run = (input: unknown) =>
    runGetQuote({
      input,
      step: memoizingStep().step,
      stepId: "tool-0-1",
      traceAnchor,
      attributes: {},
      now: NOW,
      deps: { store, bookingLinkBase: booking.base },
    });
  return { run, quoteStay, checkAvailability, unitBookable, bookingHorizon };
}

describe("runGetQuote", () => {
  it("passes only the dates and guests to the store", async () => {
    const h = harness();
    const text = await h.run({ ...INPUT, unitId: "00000000-0000-0000-0002-00000000000b" });
    expect(h.checkAvailability).toHaveBeenCalledWith("2027-02-03", "2027-02-06");
    expect(h.quoteStay).toHaveBeenCalledWith("2027-02-03", "2027-02-06", 2);
    expect(text).toContain("Total: €300.00");
  });

  it("gives no price for busy dates", async () => {
    const h = harness(quote(10000), {
      ...FREE,
      available: false,
      overlapping: [{ start: "2027-02-04", end: "2027-02-08" }],
    });
    const text = await h.run(INPUT);
    expect(text).toBe(QUOTE_NOT_AVAILABLE_TEXT);
    expect(text).not.toContain("Total");
    expect(h.quoteStay).not.toHaveBeenCalled();
  });

  it.each([
    ["synced 7 hours ago", syncedAgo(7 * HOUR_MS)],
    ["never synced", null],
  ])("gives no price when the calendar was %s", async (_label, calendarSyncedAt) => {
    const h = harness(quote(10000), { ...FREE, calendarSyncedAt });
    expect(await h.run(INPUT)).toBe(STALE_CALENDAR_TEXT);
    expect(h.quoteStay).not.toHaveBeenCalled();
  });

  it("gives no price when a recently synced calendar is degraded", async () => {
    const h = harness(quote(10000), { ...FREE, calendarDegraded: true });
    expect(await h.run(INPUT)).toBe(STALE_CALENDAR_TEXT);
    expect(h.quoteStay).not.toHaveBeenCalled();
  });

  it("returns the stay error of the availability check without a price", async () => {
    const h = harness(quote(10000), { ok: false, error: "in_the_past" });
    expect(await h.run(INPUT)).toBe(stayErrorText("in_the_past"));
    expect(h.quoteStay).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...INPUT, guests: 0 }],
    [{ ...INPUT, guests: 1.5 }],
    [{ checkIn: "2027-02-03", checkOut: "2027-02-06" }],
    [{ ...INPUT, checkOut: "2027-02-30" }],
  ])("refuses %j without a store call", async (input) => {
    const h = harness();
    expect(await h.run(input)).toBe(INVALID_QUOTE_INPUT_TEXT);
    expect(h.quoteStay).not.toHaveBeenCalled();
    expect(h.checkAvailability).not.toHaveBeenCalled();
  });
});

describe("runGetQuote booking link", () => {
  const LINK = `${LINK_BASE}/book/${UNIT_ID}?from=2027-02-03&to=2027-02-06&guests=2`;

  it("ends the quote with the link and the note when bookings are on and the unit is bookable", async () => {
    const h = harness(quote(10000), FREE, { base: LINK_BASE, bookable: true });
    const text = await h.run(INPUT);
    expect(text.split("\n").slice(-2)).toEqual([`Book: ${LINK}`, BOOKING_LINK_NOTE]);
    expect(text).not.toContain(NOT_A_BOOKING_TEXT);
  });

  it("gives the link for a check-out on the booking horizon day", async () => {
    const h = harness(quote(10000), FREE, {
      base: LINK_BASE,
      bookable: true,
      horizon: "2027-02-06",
    });
    const text = await h.run(INPUT);
    expect(h.bookingHorizon).toHaveBeenCalledTimes(1);
    expect(text.split("\n").slice(-2)).toEqual([`Book: ${LINK}`, BOOKING_LINK_NOTE]);
  });

  it("gives no link for a check-out one day after the booking horizon", async () => {
    const h = harness(quote(10000), FREE, {
      base: LINK_BASE,
      bookable: true,
      horizon: "2027-02-05",
    });
    const text = await h.run(INPUT);
    expect(text).not.toContain("Book:");
    expect(text).not.toContain("/book/");
    expect(text.split("\n").slice(-2)).toEqual([BOOKING_HORIZON_TEXT, NOT_A_BOOKING_TEXT]);
  });

  it("never asks unit_bookable while bookings are off", async () => {
    const h = harness(quote(10000), FREE, { base: null, bookable: true });
    const text = await h.run(INPUT);
    expect(h.unitBookable).not.toHaveBeenCalled();
    expect(h.bookingHorizon).not.toHaveBeenCalled();
    expect(text).toContain(NOT_A_BOOKING_TEXT);
    expect(text).not.toContain("/book/");
  });

  it("gives no link when the unit is not bookable", async () => {
    const h = harness(quote(10000), FREE, { base: LINK_BASE, bookable: false });
    const text = await h.run(INPUT);
    expect(h.bookingHorizon).not.toHaveBeenCalled();
    expect(text).not.toContain(BOOKING_HORIZON_TEXT);
    expect(text).toContain(NOT_A_BOOKING_TEXT);
    expect(text).not.toContain("/book/");
  });

  it.each([
    ["a quote error", { ok: false, error: "too_many_guests" } as QuoteResult, FREE],
    ["busy dates", quote(10000), { ...FREE, available: false }],
    ["a stale calendar", quote(10000), { ...FREE, calendarSyncedAt: null }],
  ])("gives no link and never asks unit_bookable on %s", async (_label, result, availability) => {
    const h = harness(result, availability, { base: LINK_BASE, bookable: true });
    expect(await h.run(INPUT)).not.toContain("/book/");
    expect(h.unitBookable).not.toHaveBeenCalled();
    expect(h.bookingHorizon).not.toHaveBeenCalled();
  });
});

describe("formatQuote", () => {
  it("gives the exact total from cents, the currency and that the host will confirm", () => {
    const text = formatQuote(INPUT, quote(33333));
    expect(text).toContain("3 nights.");
    expect(text).toContain("- 3 nights from 2027-02-03 x €333.33");
    expect(text).toContain("Total: €999.99");
    expect(text).toContain(NOT_A_BOOKING_TEXT);
  });

  it("formats another currency", () => {
    expect(formatQuote(INPUT, quote(7000, "GBP"))).toContain("Total: £210.00");
  });

  it("lists nights of different prices on their own lines", () => {
    const text = formatQuote(INPUT, {
      ok: true,
      nights: 3,
      nightly: [
        { date: "2027-02-03", priceCents: 7000, period: null },
        { date: "2027-02-04", priceCents: 7000, period: null },
        { date: "2027-02-05", priceCents: 9000, period: null },
      ],
      totalCents: 23000,
      currency: "EUR",
    });
    expect(text).toContain("- 2 nights from 2027-02-03 x €70.00");
    expect(text).toContain("- 1 night from 2027-02-05 x €90.00");
    expect(text).toContain("Total: €230.00");
  });

  it("has no mixed rates line for a single price", () => {
    expect(formatQuote(INPUT, quote(10000))).not.toContain("Mixed rates");
  });

  it("names the season and summarises a stay across a boundary", () => {
    const text = formatQuote(INPUT, {
      ok: true,
      nights: 3,
      nightly: [
        { date: "2027-02-03", priceCents: 10000, period: null },
        { date: "2027-02-04", priceCents: 10000, period: null },
        { date: "2027-02-05", priceCents: 14000, period: "Carnival" },
      ],
      totalCents: 34000,
      currency: "EUR",
    });
    expect(text).toContain("- 2 nights from 2027-02-03 x €100.00\n");
    expect(text).toContain("- 1 night from 2027-02-05 x €140.00 (Carnival)");
    expect(text).toContain(
      "Mixed rates: 2 nights at €100.00 and 1 night at €140.00. Explain this briefly to the guest.",
    );
    expect(text.indexOf("Mixed rates")).toBeLessThan(text.indexOf("Total: €340.00"));
  });

  it("joins three prices as a, b and c", () => {
    const text = formatQuote(
      { checkIn: "2027-02-03", checkOut: "2027-02-07", guests: 2 },
      {
        ok: true,
        nights: 4,
        nightly: [
          { date: "2027-02-03", priceCents: 10000, period: null },
          { date: "2027-02-04", priceCents: 14000, period: "Carnival" },
          { date: "2027-02-05", priceCents: 20000, period: "Peak" },
          { date: "2027-02-06", priceCents: 20000, period: "Peak" },
        ],
        totalCents: 64000,
        currency: "EUR",
      },
    );
    expect(text).toContain(
      "Mixed rates: 1 night at €100.00, 1 night at €140.00 and 2 nights at €200.00.",
    );
  });

  it("groups separate base-price runs around a season by price in the summary", () => {
    const text = formatQuote(
      { checkIn: "2027-02-03", checkOut: "2027-02-07", guests: 2 },
      {
        ok: true,
        nights: 4,
        nightly: [
          { date: "2027-02-03", priceCents: 10000, period: null },
          { date: "2027-02-04", priceCents: 14000, period: "Fair" },
          { date: "2027-02-05", priceCents: 10000, period: null },
          { date: "2027-02-06", priceCents: 10000, period: null },
        ],
        totalCents: 44000,
        currency: "EUR",
      },
    );
    expect(text).toContain("- 1 night from 2027-02-03 x €100.00\n");
    expect(text).toContain("- 1 night from 2027-02-04 x €140.00 (Fair)");
    expect(text).toContain("- 2 nights from 2027-02-05 x €100.00\n");
    expect(text).toContain("Mixed rates: 3 nights at €100.00 and 1 night at €140.00.");
  });

  it("keeps a period at the base price as its own named line, without a mixed rates line", () => {
    const text = formatQuote(INPUT, {
      ok: true,
      nights: 3,
      nightly: [
        { date: "2027-02-03", priceCents: 10000, period: null },
        { date: "2027-02-04", priceCents: 10000, period: "Same" },
        { date: "2027-02-05", priceCents: 10000, period: "Same" },
      ],
      totalCents: 30000,
      currency: "EUR",
    });
    expect(text).toContain("- 2 nights from 2027-02-04 x €100.00 (Same)");
    expect(text).not.toContain("Mixed rates");
  });

  it("turns the error codes into instructions without a price", () => {
    const tooMany = formatQuote(INPUT, { ok: false, error: "too_many_guests" });
    expect(tooMany).toContain("maximum number of guests is in the facts");
    expect(tooMany).not.toMatch(/€/);
    expect(formatQuote(INPUT, { ok: false, error: "invalid_guests" })).toContain("at least 1");
    expect(formatQuote(INPUT, { ok: false, error: "in_the_past" })).toContain(
      "dates from today on",
    );
    expect(formatQuote(INPUT, { ok: false, error: "check_out_not_after_check_in" })).toContain(
      "check-out date after the check-in date",
    );
    expect(formatQuote(INPUT, { ok: false, error: "too_far_ahead" })).toContain("365 days");
  });
});
