import { describe, expect, it, vi } from "vitest";
import type {
  ClaimedBooking,
  ConfirmFromSweeperArgs,
  ConfirmOutcome,
  ReleaseOutcome,
} from "@/bookings/booking-db";
import type { BookingRefundEvent } from "@/bookings/events";
import {
  type CheckoutSessionState,
  type SettleDeps,
  type SettleOutcome,
  settleBooking,
  sweepHolds,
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

const hold: ClaimedBooking = { bookingId: BOOKING, checkoutSessionId: "cs_test_1" };

describe("settleBooking", () => {
  it("releases a hold whose Checkout was never created, without Stripe", async () => {
    const deps = fakeDeps([]);
    await expect(
      settleBooking({ bookingId: BOOKING, checkoutSessionId: null }, deps),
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
      settleBooking({ bookingId: BOOKING_2, checkoutSessionId: "cs_test_1" }, deps),
    ).resolves.toBe("reconfirmed");
    expect(deps.confirm).toHaveBeenCalledWith(expect.objectContaining({ booking_id: BOOKING_2 }));
  });
});

describe("sweepHolds", () => {
  function run(
    holds: ClaimedBooking[],
    unsettled: ClaimedBooking[],
    outcomes: Record<string, SettleOutcome>,
    stale: string[] = [],
  ) {
    const check = vi.fn(async (booking: ClaimedBooking) => outcomes[booking.bookingId]!);
    const requestRefunds = vi.fn(async (events: BookingRefundEvent[]) => {
      void events;
      return undefined;
    });
    const log = vi.fn();
    const result = sweepHolds({
      claimHolds: async () => holds,
      claimUnsettled: async () => unsettled,
      claimStaleRefunds: async () => stale,
      check,
      requestRefunds,
      log,
    });
    return { result, check, requestRefunds, log };
  }

  it("checks each claimed booking once and counts the outcomes", async () => {
    const { result, check, log } = run(
      [hold, { bookingId: BOOKING_2, checkoutSessionId: null }],
      [hold],
      { [BOOKING]: "confirmed", [BOOKING_2]: "released" },
    );
    await expect(result).resolves.toEqual({ confirmed: 1, released: 1 });
    expect(check).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith("[bookings] hold sweeper", { confirmed: 1, released: 1 });
  });

  it("sends the refund event again for stale refunds, once per booking", async () => {
    const BOOKING_3 = "00000000-0000-0000-000b-0000000000b3";
    const { result, requestRefunds, log } = run(
      [hold],
      [{ bookingId: BOOKING_2, checkoutSessionId: "cs_2" }],
      { [BOOKING]: "confirmed", [BOOKING_2]: "refund_required" },
      [BOOKING_2, BOOKING_3, BOOKING_3],
    );
    await expect(result).resolves.toEqual({
      confirmed: 1,
      refund_required: 1,
      refund_resent: 1,
    });
    expect(requestRefunds).toHaveBeenCalledTimes(1);
    expect(requestRefunds).toHaveBeenCalledWith([
      {
        id: `booking-refund-${BOOKING_2}`,
        name: "booking/refund.requested",
        data: { booking_id: BOOKING_2 },
      },
      {
        id: `booking-refund-${BOOKING_3}`,
        name: "booking/refund.requested",
        data: { booking_id: BOOKING_3 },
      },
    ]);
    expect(log).toHaveBeenCalledWith("[bookings] hold sweeper", {
      confirmed: 1,
      refund_required: 1,
      refund_resent: 1,
    });
  });

  it("requests a refund only for refund_required bookings", async () => {
    const { result, requestRefunds } = run(
      [hold],
      [{ bookingId: BOOKING_2, checkoutSessionId: "cs_2" }],
      {
        [BOOKING]: "confirmed",
        [BOOKING_2]: "refund_required",
      },
    );
    await result;
    expect(requestRefunds).toHaveBeenCalledTimes(1);
    expect(requestRefunds).toHaveBeenCalledWith([
      {
        id: `booking-refund-${BOOKING_2}`,
        name: "booking/refund.requested",
        data: { booking_id: BOOKING_2 },
      },
    ]);
  });

  it("sends no event when nothing needs a refund", async () => {
    const { result, requestRefunds } = run([hold], [], { [BOOKING]: "released" });
    await result;
    expect(requestRefunds).not.toHaveBeenCalled();
  });

  it("propagates a failing check so the step retries", async () => {
    const check = vi.fn(async (): Promise<SettleOutcome> => {
      throw new Error("stripe down");
    });
    const requestRefunds = vi.fn(async () => undefined);
    await expect(
      sweepHolds({
        claimHolds: async () => [hold],
        claimUnsettled: async () => [],
        claimStaleRefunds: async () => [],
        check,
        requestRefunds,
        log: vi.fn(),
      }),
    ).rejects.toThrow("stripe down");
  });

  it("logs counts only, never a session id or URL", async () => {
    const { result, log } = run([hold], [], { [BOOKING]: "released" });
    await result;
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/cs_|https?:/);
  });
});
