import { describe, expect, it, vi } from "vitest";
import type { AgentStore, QuoteResult } from "@/tenant-agent/agent-db";
import {
  formatQuote,
  INVALID_QUOTE_INPUT_TEXT,
  NOT_A_BOOKING_TEXT,
  runGetQuote,
} from "@/tenant-agent/quote-tool";
import { memoizingStep } from "./memoizing-step";

const traceAnchor = { traceId: "0".repeat(32), spanId: "0".repeat(16) };
const INPUT = { checkIn: "2027-02-03", checkOut: "2027-02-06", guests: 2 };

function quote(priceCents: number, currency = "EUR"): QuoteResult {
  const nightly = ["2027-02-03", "2027-02-04", "2027-02-05"].map((date) => ({ date, priceCents }));
  return { ok: true, nights: 3, nightly, totalCents: priceCents * 3, currency };
}

function harness(result: QuoteResult = quote(10000)) {
  const quoteStay = vi.fn(async () => result);
  const store = { quoteStay } as unknown as AgentStore;
  const run = (input: unknown) =>
    runGetQuote({
      input,
      step: memoizingStep().step,
      stepId: "tool-0-1",
      traceAnchor,
      attributes: {},
      deps: { store },
    });
  return { run, quoteStay };
}

describe("runGetQuote", () => {
  it("passes only the dates and guests to the store", async () => {
    const h = harness();
    const text = await h.run({ ...INPUT, unitId: "00000000-0000-0000-0002-00000000000b" });
    expect(h.quoteStay).toHaveBeenCalledWith("2027-02-03", "2027-02-06", 2);
    expect(text).toContain("Total: €300.00");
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
        { date: "2027-02-03", priceCents: 7000 },
        { date: "2027-02-04", priceCents: 7000 },
        { date: "2027-02-05", priceCents: 9000 },
      ],
      totalCents: 23000,
      currency: "EUR",
    });
    expect(text).toContain("- 2 nights from 2027-02-03 x €70.00");
    expect(text).toContain("- 1 night from 2027-02-05 x €90.00");
    expect(text).toContain("Total: €230.00");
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
