import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import type {
  ClaimedBooking,
  ConfirmFromSweeperArgs,
  ConfirmOutcome,
  ReleaseOutcome,
} from "@/bookings/booking-db";
import type { BookingRefundEvent } from "@/bookings/events";
import {
  type CheckDeps,
  type CheckoutSessionState,
  type SettleDeps,
  type SettleOutcome,
  checkBooking,
  settleBooking,
  sweepHolds,
  sweeperErrorType,
} from "@/bookings/hold-sweeper";

vi.mock("@/lib/supabase.js", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/stripe/client", () => ({ agentStripe: vi.fn() }));

const BOOKING = "00000000-0000-0000-000b-0000000000b1";
const BOOKING_2 = "00000000-0000-0000-000b-0000000000b2";

function session(overrides: Partial<CheckoutSessionState> = {}): CheckoutSessionState {
  return {
    id: "cs_test_1",
    status: "complete",
    paymentStatus: "paid",
    paymentIntentId: "pi_1",
    amountTotal: 40002,
    currency: "eur",
    ...overrides,
  };
}

function fakeDeps(states: CheckoutSessionState[], overrides: Partial<SettleDeps> = {}) {
  const queue = [...states];
  const deps = {
    retrieveSession: vi.fn(async (id: string) => {
      void id;
      const next = queue.shift();
      if (!next) {
        throw new Error("no more session states");
      }
      return next;
    }),
    expireSession: vi.fn(async (id: string) => session({ id, status: "expired" })),
    retrieveChargeId: vi.fn(async (paymentIntentId: string) => {
      void paymentIntentId;
      return "ch_1";
    }),
    confirm: vi.fn(async (args: ConfirmFromSweeperArgs): Promise<ConfirmOutcome> => {
      void args;
      return "confirmed";
    }),
    release: vi.fn(async (bookingId: string, reason: string): Promise<ReleaseOutcome> => {
      void bookingId;
      void reason;
      return "released";
    }),
    warn: vi.fn(),
    ...overrides,
  };
  return deps;
}

const hold: ClaimedBooking = {
  bookingId: BOOKING,
  checkoutSessionId: "cs_test_1",
  sweeperFailures: 0,
};

describe("settleBooking", () => {
  it("releases a hold whose Checkout was never created, without Stripe", async () => {
    const deps = fakeDeps([]);
    await expect(
      settleBooking({ bookingId: BOOKING, checkoutSessionId: null, sweeperFailures: 0 }, deps),
    ).resolves.toBe("released");
    expect(deps.release).toHaveBeenCalledWith(BOOKING, "checkout_never_created");
    expect(deps.retrieveSession).not.toHaveBeenCalled();
  });

  it("confirms a complete and paid session with the charge and an uppercase currency", async () => {
    const deps = fakeDeps([session()]);
    await expect(settleBooking(hold, deps)).resolves.toBe("confirmed");
    expect(deps.retrieveChargeId).toHaveBeenCalledWith("pi_1");
    expect(deps.confirm).toHaveBeenCalledWith({
      booking_id: BOOKING,
      checkout_session_id: "cs_test_1",
      payment_intent_id: "pi_1",
      charge_id: "ch_1",
      amount_total: 40002,
      currency: "EUR",
    });
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("expires an open session first, then releases", async () => {
    const deps = fakeDeps([session({ status: "open", paymentStatus: "unpaid" })]);
    await expect(settleBooking(hold, deps)).resolves.toBe("released");
    expect(deps.expireSession).toHaveBeenCalledWith("cs_test_1");
    expect(deps.release).toHaveBeenCalledWith(BOOKING, "sweeper");
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it("confirms when the expire is refused because the session completed meanwhile", async () => {
    const deps = fakeDeps([session({ status: "open", paymentStatus: "unpaid" }), session()], {
      expireSession: vi.fn(async (): Promise<CheckoutSessionState> => {
        throw new Error("session is not open");
      }),
    });
    await expect(settleBooking(hold, deps)).resolves.toBe("confirmed");
    expect(deps.retrieveSession).toHaveBeenCalledTimes(2);
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("rethrows when the expire fails and the session is still open", async () => {
    const deps = fakeDeps(
      [
        session({ status: "open", paymentStatus: "unpaid" }),
        session({ status: "open", paymentStatus: "unpaid" }),
      ],
      {
        expireSession: vi.fn(async (): Promise<CheckoutSessionState> => {
          throw new Error("stripe 500");
        }),
      },
    );
    await expect(settleBooking(hold, deps)).rejects.toThrow("stripe 500");
    expect(deps.release).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it("releases an expired session", async () => {
    const deps = fakeDeps([session({ status: "expired", paymentStatus: "unpaid" })]);
    await expect(settleBooking(hold, deps)).resolves.toBe("released");
    expect(deps.release).toHaveBeenCalledWith(BOOKING, "sweeper");
    expect(deps.expireSession).not.toHaveBeenCalled();
  });

  it("leaves a complete but unpaid session alone, with a warning of ids only", async () => {
    const deps = fakeDeps([session({ paymentStatus: "unpaid" })]);
    await expect(settleBooking(hold, deps)).resolves.toBe("skipped");
    expect(deps.release).not.toHaveBeenCalled();
    expect(deps.confirm).not.toHaveBeenCalled();
    expect(deps.warn).toHaveBeenCalledWith(
      "[bookings] hold sweeper skipped a complete but unpaid session",
      { booking_id: BOOKING, checkout_session_id: "cs_test_1" },
    );
  });

  it("rejects on a Stripe error and never releases", async () => {
    const deps = fakeDeps([], {
      retrieveSession: vi.fn(async (): Promise<CheckoutSessionState> => {
        throw new Error("rate limited");
      }),
    });
    await expect(settleBooking(hold, deps)).rejects.toThrow("rate limited");
    expect(deps.release).not.toHaveBeenCalled();
  });

  it("settles a legacy paid payment through confirm", async () => {
    const deps = fakeDeps([session()], {
      confirm: vi.fn(async (): Promise<ConfirmOutcome> => "reconfirmed"),
    });
    await expect(
      settleBooking(
        { bookingId: BOOKING_2, checkoutSessionId: "cs_test_1", sweeperFailures: 0 },
        deps,
      ),
    ).resolves.toBe("reconfirmed");
    expect(deps.confirm).toHaveBeenCalledWith(expect.objectContaining({ booking_id: BOOKING_2 }));
  });
});

describe("sweepHolds", () => {
  function refundEvent(bookingId: string, id = `booking-refund-${bookingId}`): BookingRefundEvent {
    return {
      id,
      name: "booking/refund.requested",
      data: { booking_id: bookingId },
    };
  }

  function run(
    holds: ClaimedBooking[],
    unsettled: ClaimedBooking[],
    outcomes: Record<string, SettleOutcome | Error>,
    stale: { bookingId: string; resends: number }[] = [],
  ) {
    const check = vi.fn(async (booking: ClaimedBooking) => {
      const outcome = outcomes[booking.bookingId]!;
      if (outcome instanceof Error) {
        throw outcome;
      }
      return outcome;
    });
    const requestRefund = vi.fn(async (event: BookingRefundEvent) => {
      void event;
      return undefined;
    });
    const resendRefunds = vi.fn(async (events: BookingRefundEvent[]) => {
      void events;
      return undefined;
    });
    const log = vi.fn();
    const warn = vi.fn();
    const result = sweepHolds({
      claimHolds: async () => holds,
      claimUnsettled: async () => unsettled,
      claimStaleRefunds: async () => stale,
      check,
      requestRefund,
      resendRefunds,
      log,
      warn,
    });
    return { result, check, requestRefund, resendRefunds, log, warn };
  }

  it("checks each claimed booking once and counts the outcomes", async () => {
    const { result, check, log } = run(
      [hold, { bookingId: BOOKING_2, checkoutSessionId: null, sweeperFailures: 0 }],
      [hold],
      { [BOOKING]: "confirmed", [BOOKING_2]: "released" },
    );
    await expect(result).resolves.toEqual({ confirmed: 1, released: 1 });
    expect(check).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith("[bookings] hold sweeper", { confirmed: 1, released: 1 });
  });

  it("a failing first booking does not stop the second", async () => {
    const { result, check, warn } = run(
      [hold, { bookingId: BOOKING_2, checkoutSessionId: "cs_2", sweeperFailures: 0 }],
      [],
      { [BOOKING]: new Error("No such checkout.session: cs_test_1"), [BOOKING_2]: "released" },
    );
    await expect(result).resolves.toEqual({ error: 1, released: 1 });
    expect(check).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith("[bookings] hold sweeper check failed", {
      booking_id: BOOKING,
      error_type: "Error",
      error_code: null,
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/cs_|No such/);
  });

  it("a refund_required check's event is sent although a later check rejects", async () => {
    const { result, requestRefund } = run(
      [
        { bookingId: BOOKING_2, checkoutSessionId: "cs_2", sweeperFailures: 0 },
        { ...hold, bookingId: BOOKING },
      ],
      [],
      { [BOOKING_2]: "refund_required", [BOOKING]: new Error("stripe down") },
    );
    await expect(result).resolves.toEqual({ refund_required: 1, error: 1 });
    expect(requestRefund).toHaveBeenCalledTimes(1);
    expect(requestRefund).toHaveBeenCalledWith(refundEvent(BOOKING_2));
  });

  it("counts a failed refund send as error and goes on", async () => {
    const { result, requestRefund, check } = run(
      [
        { bookingId: BOOKING_2, checkoutSessionId: "cs_2", sweeperFailures: 0 },
        { ...hold, bookingId: BOOKING },
      ],
      [],
      { [BOOKING_2]: "refund_required", [BOOKING]: "released" },
    );
    requestRefund.mockRejectedValueOnce(new Error("inngest down"));
    await expect(result).resolves.toEqual({ error: 1, released: 1 });
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("sends the refund event again for stale refunds, once per booking", async () => {
    const BOOKING_3 = "00000000-0000-0000-000b-0000000000b3";
    const { result, requestRefund, resendRefunds, log } = run(
      [hold],
      [{ bookingId: BOOKING_2, checkoutSessionId: "cs_2", sweeperFailures: 0 }],
      { [BOOKING]: "confirmed", [BOOKING_2]: "refund_required" },
      [
        { bookingId: BOOKING_2, resends: 1 },
        { bookingId: BOOKING_3, resends: 1 },
        { bookingId: BOOKING_3, resends: 1 },
      ],
    );
    await expect(result).resolves.toEqual({
      confirmed: 1,
      refund_required: 1,
      refund_resent: 1,
    });
    expect(requestRefund).toHaveBeenCalledTimes(1);
    expect(requestRefund).toHaveBeenCalledWith(refundEvent(BOOKING_2));
    expect(resendRefunds).toHaveBeenCalledTimes(1);
    // A new id per re-send: Inngest drops the first request's id for 24 hours (issue #210).
    expect(resendRefunds).toHaveBeenCalledWith([
      refundEvent(BOOKING_3, `booking-refund-${BOOKING_3}-resend-1`),
    ]);
    expect(log).toHaveBeenCalledWith("[bookings] hold sweeper", {
      confirmed: 1,
      refund_required: 1,
      refund_resent: 1,
    });
  });

  it("requests a refund only for refund_required bookings", async () => {
    const { result, requestRefund, resendRefunds } = run(
      [hold],
      [{ bookingId: BOOKING_2, checkoutSessionId: "cs_2", sweeperFailures: 0 }],
      {
        [BOOKING]: "confirmed",
        [BOOKING_2]: "refund_required",
      },
    );
    await result;
    expect(requestRefund).toHaveBeenCalledTimes(1);
    expect(requestRefund).toHaveBeenCalledWith(refundEvent(BOOKING_2));
    expect(resendRefunds).not.toHaveBeenCalled();
  });

  it("sends no event when nothing needs a refund", async () => {
    const { result, requestRefund, resendRefunds } = run([hold], [], { [BOOKING]: "released" });
    await result;
    expect(requestRefund).not.toHaveBeenCalled();
    expect(resendRefunds).not.toHaveBeenCalled();
  });

  it("logs counts only, never a session id or URL", async () => {
    const { result, log } = run([hold], [], { [BOOKING]: "released" });
    await result;
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/cs_|https?:/);
  });
});

function missingSession(): Stripe.errors.StripeInvalidRequestError {
  return new Stripe.errors.StripeInvalidRequestError({
    type: "invalid_request_error",
    code: "resource_missing",
    message: "No such checkout.session: cs_test_1; sk_test_secret",
  });
}

describe("sweeperErrorType", () => {
  it("reads Stripe's raw type and code, not stripe-node's class name", () => {
    expect(missingSession().type).toBe("StripeInvalidRequestError");
    expect(sweeperErrorType(missingSession())).toEqual({
      type: "invalid_request_error",
      code: "resource_missing",
    });
  });

  it("falls back to the error name without a code", () => {
    expect(sweeperErrorType(new TypeError("boom"))).toEqual({ type: "TypeError", code: null });
    expect(sweeperErrorType("boom")).toEqual({ type: "unknown", code: null });
    expect(sweeperErrorType(null)).toEqual({ type: "unknown", code: null });
  });
});

describe("checkBooking", () => {
  function checkDeps(settle: CheckDeps["settle"]) {
    return {
      settle: vi.fn(settle),
      recordFailure: vi.fn(
        async (bookingId: string, errorType: string, errorCode: string | null) => {
          void bookingId;
          void errorType;
          void errorCode;
          return 3;
        },
      ),
      clearFailure: vi.fn(async (bookingId: string) => {
        void bookingId;
      }),
      warn: vi.fn(),
    };
  }

  it("records a failure with the Stripe error type and code and returns error", async () => {
    const deps = checkDeps(async () => {
      throw missingSession();
    });
    await expect(checkBooking(hold, deps)).resolves.toBe("error");
    expect(deps.recordFailure).toHaveBeenCalledWith(
      BOOKING,
      "invalid_request_error",
      "resource_missing",
    );
    expect(deps.clearFailure).not.toHaveBeenCalled();
    expect(deps.warn).toHaveBeenCalledWith("[bookings] hold sweeper check failed", {
      booking_id: BOOKING,
      error_type: "invalid_request_error",
      error_code: "resource_missing",
      failures: 3,
    });
    expect(JSON.stringify(deps.warn.mock.calls)).not.toMatch(/cs_|sk_|No such/);
  });

  it("clears the failures of a booking that had some once its check succeeds", async () => {
    const deps = checkDeps(async () => "released");
    await expect(checkBooking({ ...hold, sweeperFailures: 2 }, deps)).resolves.toBe("released");
    expect(deps.clearFailure).toHaveBeenCalledWith(BOOKING);
    expect(deps.recordFailure).not.toHaveBeenCalled();
  });

  it("does not touch the failure table for a booking without failures", async () => {
    const deps = checkDeps(async () => "confirmed");
    await expect(checkBooking(hold, deps)).resolves.toBe("confirmed");
    expect(deps.clearFailure).not.toHaveBeenCalled();
    expect(deps.recordFailure).not.toHaveBeenCalled();
  });

  it("lets a failure to record the failure throw (the sweep counts it as error)", async () => {
    const deps = checkDeps(async () => {
      throw new Error("stripe down");
    });
    deps.recordFailure.mockRejectedValueOnce(new Error("database down"));
    await expect(checkBooking(hold, deps)).rejects.toThrow("database down");
  });
});
