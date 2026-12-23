import { describe, expect, it } from "vitest";
import {
  grantsPro,
  planForStatus,
  planPriceText,
  proPriceText,
  subscriptionLabel,
} from "@/lib/billing";

describe("planForStatus", () => {
  it("gives pro for active, trialing and past_due", () => {
    for (const status of ["active", "trialing", "past_due"]) {
      expect(planForStatus(status)).toBe("pro");
      expect(grantsPro(status)).toBe(true);
    }
  });

  it("gives free for every other status and for none", () => {
    for (const status of [
      "canceled",
      "unpaid",
      "incomplete",
      "incomplete_expired",
      "paused",
      null,
      undefined,
    ]) {
      expect(planForStatus(status)).toBe("free");
    }
  });
});

describe("proPriceText", () => {
  it("formats a monthly price and refuses a price without an amount or interval", () => {
    const price = { unit_amount: 2900, currency: "eur", recurring: { interval: "month" } };
    expect(proPriceText(price)).toBe("€29 per month");
    expect(planPriceText(0, "eur", "month")).toBe("€0 per month");
    expect(planPriceText(2950, "eur", "month")).toBe("€29.50 per month");
    expect(proPriceText({ ...price, unit_amount: null })).toBeNull();
    expect(proPriceText({ ...price, recurring: null })).toBeNull();
  });
});

describe("subscriptionLabel", () => {
  it("names a missing subscription", () => {
    expect(subscriptionLabel(null)).toBe("No subscription.");
  });

  it("shows the renewal date or the end at period end", () => {
    const row = {
      status: "active",
      current_period_end: "2027-01-01T10:00:00.000Z",
      cancel_at_period_end: false,
    };
    expect(subscriptionLabel(row)).toBe("Renews on 1 January 2027.");
    expect(subscriptionLabel({ ...row, cancel_at_period_end: true })).toBe(
      "Ends on 1 January 2027.",
    );
  });

  it("shows only the status of an ended subscription", () => {
    expect(
      subscriptionLabel({
        status: "canceled",
        current_period_end: "2027-01-01T10:00:00.000Z",
        cancel_at_period_end: false,
      }),
    ).toBe("Subscription: canceled.");
  });
});
