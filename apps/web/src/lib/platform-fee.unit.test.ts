import { describe, expect, it } from "vitest";
import { MAX_PRICE_CENTS } from "@/lib/form-values";
import {
  feePercentText,
  payoutLineText,
  payoutPreview,
  priceForPayout,
  priceSuggestion,
} from "@/lib/platform-fee";

describe("payoutPreview", () => {
  // The same table as supabase/tests/platform_fee.test.sql.
  it.each([
    [0, 0, 0],
    [1, 0, 1],
    [9, 0, 9],
    [10, 1, 9],
    [1085, 108, 977],
    [3255, 325, 2930],
    [10800, 1080, 9720],
    [11111, 1111, 10000],
    [99999, 9999, 90000],
    [MAX_PRICE_CENTS, 1000000, 9000000],
  ])("splits %i cents at 1000 bps into %i and %i", (total, feeCents, payoutCents) => {
    expect(payoutPreview(total, 1000)).toEqual({ feeCents, payoutCents });
  });

  it("follows the rate it is given", () => {
    expect(payoutPreview(30002, 1234).feeCents).toBe(3702);
    expect(payoutPreview(30002, 0)).toEqual({ feeCents: 0, payoutCents: 30002 });
    expect(payoutPreview(30002, 10000)).toEqual({ feeCents: 30002, payoutCents: 0 });
  });
});

describe("priceForPayout", () => {
  const targets = [1, 9, 10, 9000, 10000, 97777, 9000000];
  const cases = [0, 1, 1000, 1234, 2500].flatMap((bps) =>
    targets
      .filter((target) => payoutPreview(MAX_PRICE_CENTS, bps).payoutCents >= target)
      .map((target) => [bps, target] as const),
  );

  it.each(cases)("at %i bps finds the smallest price that pays %i", (bps, target) => {
    const price = priceForPayout(target, bps);
    if (price === null) throw new Error("no price");
    expect(payoutPreview(price, bps).payoutCents).toBeGreaterThanOrEqual(target);
    expect(payoutPreview(price - 1, bps).payoutCents).toBeLessThan(target);
  });

  it("gives 111.11 for 100.00 at 10 percent", () => {
    expect(priceForPayout(10000, 1000)).toBe(11111);
  });

  it("gives null when the highest price pays less", () => {
    // One cent under the maximum: its fee truncates to 999999.
    expect(priceForPayout(9000000, 1000)).toBe(MAX_PRICE_CENTS - 1);
    expect(priceForPayout(9000001, 1000)).toBeNull();
    expect(priceForPayout(1, 10000)).toBeNull();
  });
});

describe("feePercentText", () => {
  it.each([
    [0, "0%"],
    [5, "0.05%"],
    [1000, "10%"],
    [1250, "12.5%"],
    [1234, "12.34%"],
    [10000, "100%"],
  ])("writes %i bps as %s", (bps, text) => {
    expect(feePercentText(bps)).toBe(text);
  });
});

describe("payoutLineText", () => {
  it("shows both amounts in the currency", () => {
    expect(payoutLineText("108", "EUR", 1000)).toBe(
      "Guests see €108.00 per night · You receive €97.20 per night after the 10% platform fee.",
    );
    expect(payoutLineText("108", "GBP", 1250)).toBe(
      "Guests see £108.00 per night · You receive £94.50 per night after the 12.5% platform fee.",
    );
  });

  it("accepts a price of 0", () => {
    expect(payoutLineText("0", "EUR", 1000)).toBe(
      "Guests see €0.00 per night · You receive €0.00 per night after the 10% platform fee.",
    );
  });

  it.each(["", "abc", "1.234", "-5", "100000.01"])("has no line for %j", (price) => {
    expect(payoutLineText(price, "EUR", 1000)).toBeNull();
  });
});

describe("priceSuggestion", () => {
  it("suggests the smallest price for the amount", () => {
    expect(priceSuggestion("100", "EUR", 1000)).toEqual({
      kind: "price",
      priceCents: 11111,
      text: "Set your price to €111.11 to receive €100.00 per night",
    });
    expect(priceSuggestion("90", "GBP", 1000)).toMatchObject({
      text: "Set your price to £99.99 to receive £90.00 per night",
    });
  });

  it("says when no allowed price pays the amount", () => {
    expect(priceSuggestion("90000.01", "EUR", 1000)).toEqual({
      kind: "too_high",
      text: "No price up to €100,000.00 per night pays that much.",
    });
  });

  it.each(["", "0", "0.00", "abc", "1.234", "-5", "100000.01"])(
    "suggests nothing for %j",
    (amount) => {
      expect(priceSuggestion(amount, "EUR", 1000)).toBeNull();
    },
  );
});
