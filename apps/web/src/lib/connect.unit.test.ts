import { describe, expect, it } from "vitest";
import {
  CONNECT_COUNTRIES,
  disabledReasonText,
  isConnectCountry,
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
