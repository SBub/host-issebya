import type { SupabaseClient } from "@supabase/supabase-js";
import { NonRetriableError } from "inngest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReleaseArgs, ReleaseOutcome } from "@/bookings/booking-db";
import { type BookingRefundEvent, bookingStripeEventDataSchema } from "@/bookings/events";
import {
  applyBookingPaymentEvent,
  applyBookingPaymentEventRpc,
  retrieveLatestChargeId,
  STRIPE_BOOKING_CONCURRENCY,
  type ApplyBookingPaymentEventArgs,
  type BookingPaymentOutcome,
} from "@/bookings/stripe-booking-event";

vi.mock("@/lib/supabase.js", () => ({ createAdminClient: vi.fn() }));

const retrieve = vi.hoisted(() => vi.fn());
vi.mock("@/stripe/client", () => ({
  agentStripe: () => ({ paymentIntents: { retrieve } }),
}));

const BOOKING = "00000000-0000-0000-000b-0000000000b1";

function eventData(overrides: Record<string, unknown> = {}) {
  return {
    event_id: "evt_1",
    type: "checkout.session.completed",
    created: "2026-12-01T10:00:00.000Z",
    checkout_session_id: "cs_test_1",
    booking_id: BOOKING,
    payment_intent_id: "pi_1",
    amount_total: 40002,
    currency: "EUR",
    ...overrides,
  };
}

function expiredData() {
  return {
    event_id: "evt_2",
    type: "checkout.session.expired",
    created: "2026-12-01T10:36:00.000Z",
    checkout_session_id: "cs_test_1",
    booking_id: BOOKING,
  };
}

function fakeApply(outcome: BookingPaymentOutcome) {
  return vi.fn(async (args: ApplyBookingPaymentEventArgs) => {
    void args;
    return outcome;
  });
}

function fakeRelease(outcome: ReleaseOutcome = "released") {
  return vi.fn(async (args: ReleaseArgs) => {
    void args;
    return outcome;
  });
}

function fakeRefund() {
  return vi.fn(async (event: BookingRefundEvent) => {
    void event;
    return undefined;
  });
}

// The expired branch and the refund request are unused unless a test passes its own.
// The payment's booking for the session; null makes the job fall back to the metadata booking.
function fakeTarget(bookingId: string | null = null) {
  return vi.fn(async (checkoutSessionId: string) => {
    void checkoutSessionId;
    return bookingId;
  });
}

function fakeTrack() {
  return vi.fn(async (bookingId: string, paidAt: string) => {
    void bookingId;
    void paidAt;
  });
}

const lanes = () => ({
  release: fakeRelease(),
  refundTarget: fakeTarget(),
  requestRefund: fakeRefund(),
  trackPaid: fakeTrack(),
});

function fakeCharge(chargeId: string | null = "ch_1") {
  return vi.fn(async (paymentIntentId: string) => {
    void paymentIntentId;
    return chargeId;
  });
}

describe("applyBookingPaymentEvent", () => {
  it("reads the charge, then maps the event to apply_booking_payment_event's parameters", async () => {
    const retrieveChargeId = fakeCharge();
    const apply = fakeApply("confirmed");
    await expect(
      applyBookingPaymentEvent({
        data: eventData(),
        retrieveChargeId,
        apply,
        log: vi.fn(),
        ...lanes(),
      }),
    ).resolves.toBe("confirmed");
    expect(retrieveChargeId).toHaveBeenCalledWith("pi_1");
    expect(apply).toHaveBeenCalledWith({
      event_id: "evt_1",
      event_type: "checkout.session.completed",
      event_created: "2026-12-01T10:00:00.000Z",
      checkout_session_id: "cs_test_1",
      booking_id: BOOKING,
      payment_intent_id: "pi_1",
      charge_id: "ch_1",
      amount_total: 40002,
      currency: "EUR",
    });
  });

  it("passes a null charge id when the intent has no charge yet", async () => {
    const apply = fakeApply("confirmed");
    await applyBookingPaymentEvent({
      data: eventData(),
      retrieveChargeId: fakeCharge(null),
      apply,
      log: vi.fn(),
      ...lanes(),
    });
    expect(apply.mock.calls[0]?.[0].charge_id).toBeNull();
  });

  it("rejects malformed data without calling Stripe or the database", async () => {
    const { booking_id: _omitted, ...withoutBooking } = eventData();
    void _omitted;
    for (const data of [
      withoutBooking,
      eventData({ booking_id: "not-a-uuid" }),
      eventData({ currency: "eur" }),
      eventData({ amount_total: 400.02 }),
      eventData({ amount_total: -1 }),
      eventData({ checkout_session_id: "sess_1" }),
      eventData({ payment_intent_id: "ch_1" }),
      eventData({ event_id: "not-an-event" }),
      eventData({ type: "checkout.session.refunded" }),
      { ...eventData({ type: "checkout.session.expired" }), booking_id: "not-a-uuid" },
      eventData({ created: "yesterday" }),
      null,
    ]) {
      const retrieveChargeId = fakeCharge();
      const apply = fakeApply("confirmed");
      const release = fakeRelease();
      await expect(
        applyBookingPaymentEvent({
          data,
          retrieveChargeId,
          apply,
          release,
          refundTarget: fakeTarget(),
          requestRefund: fakeRefund(),
          trackPaid: fakeTrack(),
        }),
      ).rejects.toBeInstanceOf(NonRetriableError);
      expect(retrieveChargeId).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
    }
  });

  it("rethrows a Stripe error so Inngest retries, without applying", async () => {
    const apply = fakeApply("confirmed");
    const retrieveChargeId = vi.fn(async () => {
      throw new Error("stripe down");
    });
    const result = applyBookingPaymentEvent({
      data: eventData(),
      retrieveChargeId,
      apply,
      ...lanes(),
    });
    await expect(result).rejects.toThrow("stripe down");
    await expect(result).rejects.not.toBeInstanceOf(NonRetriableError);
    expect(apply).not.toHaveBeenCalled();
  });

  it("rethrows a database error so Inngest retries", async () => {
    const apply = vi.fn(async () => {
      throw new Error("apply_booking_payment_event failed: boom");
    });
    const result = applyBookingPaymentEvent({
      data: eventData(),
      retrieveChargeId: fakeCharge(),
      apply,
      ...lanes(),
    });
    await expect(result).rejects.toThrow("boom");
    await expect(result).rejects.not.toBeInstanceOf(NonRetriableError);
  });

  it.each(["unknown_booking", "refund_required"] as const)(
    "warns on %s with ids only",
    async (outcome) => {
      const log = vi.fn();
      const warn = vi.fn();
      await expect(
        applyBookingPaymentEvent({
          data: eventData(),
          retrieveChargeId: fakeCharge(),
          apply: fakeApply(outcome),
          log,
          warn,
          ...lanes(),
        }),
      ).resolves.toBe(outcome);
      expect(log).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(`[bookings] stripe booking event ${outcome}`, {
        event_id: "evt_1",
        booking_id: BOOKING,
        checkout_session_id: "cs_test_1",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/sk_|whsec_|https?:/);
    },
  );

  it.each([
    "confirmed",
    "already_confirmed",
    "reconfirmed",
    "already_refunded",
    "duplicate",
  ] as const)("logs %s as info", async (outcome) => {
    const log = vi.fn();
    const warn = vi.fn();
    await expect(
      applyBookingPaymentEvent({
        data: eventData(),
        retrieveChargeId: fakeCharge(),
        apply: fakeApply(outcome),
        log,
        warn,
        ...lanes(),
      }),
    ).resolves.toBe(outcome);
    expect(warn).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(`[bookings] stripe booking event ${outcome}`, {
      event_id: "evt_1",
      booking_id: BOOKING,
      checkout_session_id: "cs_test_1",
    });
  });

  it("requests one refund for refund_required, with the booking's event id", async () => {
    const requestRefund = fakeRefund();
    const refundTarget = fakeTarget(BOOKING);
    await applyBookingPaymentEvent({
      data: eventData(),
      retrieveChargeId: fakeCharge(),
      apply: fakeApply("refund_required"),
      release: fakeRelease(),
      refundTarget,
      requestRefund,
      trackPaid: fakeTrack(),
      warn: vi.fn(),
    });
    expect(refundTarget).toHaveBeenCalledWith("cs_test_1");
    expect(requestRefund).toHaveBeenCalledTimes(1);
    expect(requestRefund).toHaveBeenCalledWith({
      id: `booking-refund-${BOOKING}`,
      name: "booking/refund.requested",
      data: { booking_id: BOOKING },
    });
  });

  it("names the payment's booking when it differs from the metadata booking (#203)", async () => {
    const PAYMENT_BOOKING = "00000000-0000-0000-000b-0000000000b9";
    const requestRefund = fakeRefund();
    await applyBookingPaymentEvent({
      data: eventData(),
      retrieveChargeId: fakeCharge(),
      apply: fakeApply("refund_required"),
      release: fakeRelease(),
      refundTarget: fakeTarget(PAYMENT_BOOKING),
      requestRefund,
      trackPaid: fakeTrack(),
      warn: vi.fn(),
    });
    expect(requestRefund).toHaveBeenCalledTimes(1);
    expect(requestRefund).toHaveBeenCalledWith({
      id: `booking-refund-${PAYMENT_BOOKING}`,
      name: "booking/refund.requested",
      data: { booking_id: PAYMENT_BOOKING },
    });
  });

  it("falls back to the metadata booking when no payment has the session", async () => {
    const requestRefund = fakeRefund();
    await applyBookingPaymentEvent({
      data: eventData(),
      retrieveChargeId: fakeCharge(),
      apply: fakeApply("refund_required"),
      release: fakeRelease(),
      refundTarget: fakeTarget(null),
      requestRefund,
      trackPaid: fakeTrack(),
      warn: vi.fn(),
    });
    expect(requestRefund).toHaveBeenCalledWith(
      expect.objectContaining({ data: { booking_id: BOOKING } }),
    );
  });

  it.each(["confirmed", "reconfirmed", "already_refunded", "unknown_booking"] as const)(
    "requests no refund for %s",
    async (outcome) => {
      const requestRefund = fakeRefund();
      await applyBookingPaymentEvent({
        data: eventData(),
        retrieveChargeId: fakeCharge(),
        apply: fakeApply(outcome),
        release: fakeRelease(),
        refundTarget: fakeTarget(),
        requestRefund,
        trackPaid: fakeTrack(),
        log: vi.fn(),
        warn: vi.fn(),
      });
      expect(requestRefund).not.toHaveBeenCalled();
    },
  );

  it("releases the hold on an expired session, without Stripe or apply", async () => {
    const retrieveChargeId = fakeCharge();
    const apply = fakeApply("confirmed");
    const release = fakeRelease("released");
    const requestRefund = fakeRefund();
    const log = vi.fn();
    await expect(
      applyBookingPaymentEvent({
        data: expiredData(),
        retrieveChargeId,
        apply,
        release,
        refundTarget: fakeTarget(),
        requestRefund,
        trackPaid: fakeTrack(),
        log,
      }),
    ).resolves.toBe("released");
    expect(release).toHaveBeenCalledWith({
      booking_id: BOOKING,
      reason: "session_expired",
      event_id: "evt_2",
      checkout_session_id: "cs_test_1",
    });
    expect(retrieveChargeId).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(requestRefund).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("[bookings] stripe booking event released", {
      event_id: "evt_2",
      booking_id: BOOKING,
      checkout_session_id: "cs_test_1",
    });
  });

  it("rethrows a release error so Inngest retries", async () => {
    const release = vi.fn(async (): Promise<ReleaseOutcome> => {
      throw new Error("release_booking_hold_system failed: boom");
    });
    const result = applyBookingPaymentEvent({
      data: expiredData(),
      retrieveChargeId: fakeCharge(),
      apply: fakeApply("confirmed"),
      release,
      refundTarget: fakeTarget(),
      requestRefund: fakeRefund(),
      trackPaid: fakeTrack(),
    });
    await expect(result).rejects.toThrow("boom");
    await expect(result).rejects.not.toBeInstanceOf(NonRetriableError);
  });

  it.each(["confirmed", "reconfirmed"] as const)(
    "tracks %s once, last, with the Stripe event time",
    async (outcome) => {
      const log = vi.fn();
      const trackPaid = fakeTrack();
      await applyBookingPaymentEvent({
        data: eventData(),
        retrieveChargeId: fakeCharge(),
        apply: fakeApply(outcome),
        log,
        ...lanes(),
        trackPaid,
      });
      expect(trackPaid.mock.calls).toEqual([[BOOKING, "2026-12-01T10:00:00.000Z"]]);
      expect(trackPaid.mock.invocationCallOrder[0]).toBeGreaterThan(
        log.mock.invocationCallOrder[0] as number,
      );
    },
  );

  it.each([
    "duplicate",
    "already_confirmed",
    "refund_required",
    "already_refunded",
    "unknown_booking",
  ] as const)("tracks nothing for %s", async (outcome) => {
    const trackPaid = fakeTrack();
    await applyBookingPaymentEvent({
      data: eventData(),
      retrieveChargeId: fakeCharge(),
      apply: fakeApply(outcome),
      log: vi.fn(),
      warn: vi.fn(),
      ...lanes(),
      trackPaid,
    });
    expect(trackPaid).not.toHaveBeenCalled();
  });

  it("tracks nothing for an expired session", async () => {
    const trackPaid = fakeTrack();
    await applyBookingPaymentEvent({
      data: expiredData(),
      retrieveChargeId: fakeCharge(),
      apply: fakeApply("confirmed"),
      log: vi.fn(),
      ...lanes(),
      trackPaid,
    });
    expect(trackPaid).not.toHaveBeenCalled();
  });

  it("still returns confirmed when tracking throws, and warns", async () => {
    const warn = vi.fn();
    await expect(
      applyBookingPaymentEvent({
        data: eventData(),
        retrieveChargeId: fakeCharge(),
        apply: fakeApply("confirmed"),
        log: vi.fn(),
        warn,
        ...lanes(),
        trackPaid: vi.fn(async () => {
          throw new TypeError("posthog down");
        }),
      }),
    ).resolves.toBe("confirmed");
    expect(warn.mock.calls).toEqual([
      ["[analytics] booking_paid failed", { booking_id: BOOKING, error: "TypeError" }],
    ]);
  });

  it("runs one event per booking at a time", () => {
    expect(STRIPE_BOOKING_CONCURRENCY).toEqual({ limit: 1, key: "event.data.booking_id" });
    const key = STRIPE_BOOKING_CONCURRENCY.key.replace("event.data.", "");
    for (const option of bookingStripeEventDataSchema.options) {
      expect(Object.keys(option.shape)).toContain(key);
    }
  });
});

describe("applyBookingPaymentEventRpc", () => {
  const args: ApplyBookingPaymentEventArgs = {
    event_id: "evt_1",
    event_type: "checkout.session.completed",
    event_created: "2026-12-01T10:00:00.000Z",
    checkout_session_id: "cs_test_1",
    booking_id: BOOKING,
    payment_intent_id: "pi_1",
    charge_id: null,
    amount_total: 40002,
    currency: "EUR",
  };

  function client(result: { data: unknown; error: { message: string } | null }) {
    const rpc = vi.fn(async () => result);
    return { client: { rpc } as unknown as SupabaseClient, rpc };
  }

  it("returns a known outcome", async () => {
    const { client: fake, rpc } = client({ data: "confirmed", error: null });
    await expect(applyBookingPaymentEventRpc(fake, args)).resolves.toBe("confirmed");
    expect(rpc).toHaveBeenCalledWith("apply_booking_payment_event", args);
  });

  it("throws on a database error", async () => {
    const { client: fake } = client({ data: null, error: { message: "boom" } });
    await expect(applyBookingPaymentEventRpc(fake, args)).rejects.toThrow(
      "[bookings] apply_booking_payment_event failed: boom",
    );
  });

  it("throws on an unknown return value", async () => {
    const { client: fake } = client({ data: "applied", error: null });
    await expect(applyBookingPaymentEventRpc(fake, args)).rejects.toThrow(
      '[bookings] apply_booking_payment_event returned "applied"',
    );
  });
});

describe("retrieveLatestChargeId", () => {
  beforeEach(() => {
    retrieve.mockReset();
  });

  it("returns a string latest_charge", async () => {
    retrieve.mockResolvedValue({ id: "pi_1", latest_charge: "ch_1" });
    await expect(retrieveLatestChargeId("pi_1")).resolves.toBe("ch_1");
    expect(retrieve).toHaveBeenCalledWith("pi_1", { expand: ["latest_charge"] });
  });

  it("returns an expanded latest_charge's id", async () => {
    retrieve.mockResolvedValue({ id: "pi_1", latest_charge: { id: "ch_2", object: "charge" } });
    await expect(retrieveLatestChargeId("pi_1")).resolves.toBe("ch_2");
  });

  it("returns null without a charge", async () => {
    retrieve.mockResolvedValue({ id: "pi_1", latest_charge: null });
    await expect(retrieveLatestChargeId("pi_1")).resolves.toBeNull();
  });

  it("lets a Stripe error propagate", async () => {
    retrieve.mockRejectedValue(new Error("rate limited"));
    await expect(retrieveLatestChargeId("pi_1")).rejects.toThrow("rate limited");
  });
});
