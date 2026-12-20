import { describe, expect, it } from "vitest";
import {
  CONNECT_COUNTRIES,
  connectErrorLog,
  disabledReasonText,
  isConnectCountry,
  payoutsStatusColor,
  payoutsStatusText,
  type PayoutsState,
} from "@/lib/connect";

const NOT_LINKED: PayoutsState = {
  linked: false,
  transfersActive: false,
  payoutsEnabled: false,
  detailsSubmitted: false,
  disabledReason: null,
  bookingsReady: false,
};

describe("isConnectCountry", () => {
  it("accepts only the allowed countries", () => {
    for (const code of CONNECT_COUNTRIES) {
      expect(isConnectCountry(code)).toBe(true);
    }
    expect(isConnectCountry("US")).toBe(false);
    expect(isConnectCountry("de")).toBe(false);
    expect(isConnectCountry(null)).toBe(false);
  });
});

describe("payoutsStatusText", () => {
  it("says not set up without an account", () => {
    expect(payoutsStatusText(NOT_LINKED)).toBe("Not set up");
  });

  it("says ready only when the database says bookings are ready", () => {
    const linked = { ...NOT_LINKED, linked: true, transfersActive: true, payoutsEnabled: true };
    expect(payoutsStatusText({ ...linked, bookingsReady: true })).toBe("Ready to receive payouts");
    expect(payoutsStatusText({ ...linked, bookingsReady: null })).toBe(
      "Stripe needs more information: finish the setup in Stripe",
    );
  });

  it("explains why the account is not ready", () => {
    expect(
      payoutsStatusText({
        ...NOT_LINKED,
        linked: true,
        disabledReason: "requirements.pending_verification",
      }),
    ).toBe("Stripe needs more information: Stripe is verifying your information");
  });
});

describe("payoutsStatusColor", () => {
  it("is gray without an account", () => {
    expect(payoutsStatusColor(NOT_LINKED)).toBe("gray");
  });

  it("is green only when the database says bookings are ready", () => {
    const linked = { ...NOT_LINKED, linked: true };
    expect(payoutsStatusColor({ ...linked, bookingsReady: true })).toBe("green");
    expect(payoutsStatusColor({ ...linked, bookingsReady: false })).toBe("amber");
    expect(payoutsStatusColor({ ...linked, bookingsReady: null })).toBe("amber");
  });
});

describe("disabledReasonText", () => {
  it("never shows a raw code", () => {
    for (const code of [
      "requirements.past_due",
      "requirements.pending_verification",
      "listed",
      "under_review",
      "rejected.fraud",
      "platform_paused",
      "other",
      "something_new",
    ]) {
      expect(disabledReasonText(code)).not.toContain(code);
    }
    expect(disabledReasonText("rejected.terms_of_service")).toMatch(/rejected/);
    expect(disabledReasonText(null)).toBe("finish the setup in Stripe");
  });
});

describe("connectErrorLog", () => {
  it("keeps Stripe's code, message and request id, and nothing else", () => {
    const err = Object.assign(new Error("Connect is not enabled"), {
      type: "StripeInvalidRequestError",
      code: "platform_not_connect",
      requestId: "req_123",
      headers: { "idempotency-key": "connect-account-x" },
      raw: { message: "Connect is not enabled" },
    });
    expect(connectErrorLog(err)).toEqual({
      error: "StripeInvalidRequestError",
      code: "platform_not_connect",
      message: "Connect is not enabled",
      request_id: "req_123",
    });
  });

  it("gives a plain error its name only", () => {
    expect(connectErrorLog(new Error("secret detail"))).toEqual({ error: "Error" });
  });

  it("gives a non-object unknown", () => {
    expect(connectErrorLog("boom")).toEqual({ error: "unknown" });
    expect(connectErrorLog(null)).toEqual({ error: "unknown" });
  });
});
