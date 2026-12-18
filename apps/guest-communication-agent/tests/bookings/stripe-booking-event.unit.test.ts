import type { SupabaseClient } from "@supabase/supabase-js";
import { NonRetriableError } from "inngest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bookingStripeEventDataSchema } from "@/bookings/events";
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

function fakeApply(outcome: BookingPaymentOutcome) {
  return vi.fn(async (args: ApplyBookingPaymentEventArgs) => {
    void args;
    return outcome;
  });
}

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
      applyBookingPaymentEvent({ data: eventData(), retrieveChargeId, apply, log: vi.fn() }),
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
      eventData({ type: "checkout.session.expired" }),
      eventData({ created: "yesterday" }),
      null,
    ]) {
      const retrieveChargeId = fakeCharge();
      const apply = fakeApply("confirmed");
      await expect(
        applyBookingPaymentEvent({ data, retrieveChargeId, apply }),
      ).rejects.toBeInstanceOf(NonRetriableError);
      expect(retrieveChargeId).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
    }
  });

  it("rethrows a Stripe error so Inngest retries, without applying", async () => {
    const apply = fakeApply("confirmed");
    const retrieveChargeId = vi.fn(async () => {
      throw new Error("stripe down");
    });
    const result = applyBookingPaymentEvent({ data: eventData(), retrieveChargeId, apply });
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
    });
    await expect(result).rejects.toThrow("boom");
    await expect(result).rejects.not.toBeInstanceOf(NonRetriableError);
  });

  it.each(["unknown_booking", "payment_after_expiry"] as const)(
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

  it.each(["confirmed", "already_confirmed", "duplicate"] as const)(
    "logs %s as info",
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
        }),
      ).resolves.toBe(outcome);
      expect(warn).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(`[bookings] stripe booking event ${outcome}`, {
        event_id: "evt_1",
        booking_id: BOOKING,
        checkout_session_id: "cs_test_1",
      });
    },
  );

  it("runs one event per booking at a time", () => {
    expect(STRIPE_BOOKING_CONCURRENCY).toEqual({ limit: 1, key: "event.data.booking_id" });
    expect(Object.keys(bookingStripeEventDataSchema.shape)).toContain(
      STRIPE_BOOKING_CONCURRENCY.key.replace("event.data.", ""),
    );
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
