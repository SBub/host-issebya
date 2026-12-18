import { afterEach, describe, expect, it, vi } from "vitest";
import type { PendingRefund, RecordedRefund, RefundRecordOutcome } from "@/bookings/booking-db";
import {
  BOOKING_REFUND_CONCURRENCY,
  type ChargeState,
  type RefundAttempt,
  type RefundStripe,
  type RefundSummary,
  createOrReuseRefund,
  handleBookingRefundFailure,
  refundBooking,
} from "@/bookings/booking-refund";
import { bookingRefundEventDataSchema } from "@/bookings/events";

vi.mock("@/lib/supabase.js", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/stripe/client", () => ({ agentStripe: vi.fn() }));

const BOOKING = "00000000-0000-0000-000b-0000000000b1";
const TARGET: PendingRefund = {
  paymentId: "00000000-0000-0000-000f-0000000000f1",
  paymentIntentId: "pi_1",
};

const UNTOUCHED: ChargeState = { amount: 19000, amountRefunded: 0, disputed: false };

function fakeStripe(existing: RefundSummary[] = [], charge: ChargeState | null = UNTOUCHED) {
  const stripe = {
    list: vi.fn(async (paymentIntentId: string) => {
      void paymentIntentId;
      return existing;
    }),
    charge: vi.fn(async (paymentIntentId: string) => {
      void paymentIntentId;
      return charge;
    }),
    create: vi.fn(async (args: Parameters<RefundStripe["create"]>[0]) => {
      return { id: "re_new", amount: args.amount ?? 19000, currency: "eur" };
    }),
  };
  return stripe;
}

const NEW_REFUND: RecordedRefund = { id: "re_new", amountCents: 19000, currency: "EUR" };
const NEW_ATTEMPT: RefundAttempt = { kind: "refund", refund: NEW_REFUND };

describe("createOrReuseRefund", () => {
  it("creates a refund with the idempotency key, reason and booking id", async () => {
    const stripe = fakeStripe();
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual(NEW_ATTEMPT);
    expect(stripe.list).toHaveBeenCalledWith("pi_1");
    expect(stripe.create).toHaveBeenCalledWith({
      paymentIntentId: "pi_1",
      bookingId: BOOKING,
      idempotencyKey: `booking-refund-${TARGET.paymentId}`,
    });
  });

  it("reuses an existing refund of this booking without creating one", async () => {
    const stripe = fakeStripe([
      { id: "re_old", status: "succeeded", bookingId: BOOKING, amount: 20000, currency: "eur" },
    ]);
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual({
      kind: "refund",
      refund: { id: "re_old", amountCents: 20000, currency: "EUR" },
    });
    expect(stripe.create).not.toHaveBeenCalled();
    expect(stripe.charge).not.toHaveBeenCalled();
  });

  it("reuses a pending refund too", async () => {
    const stripe = fakeStripe([
      { id: "re_pending", status: "pending", bookingId: BOOKING, amount: 20000, currency: "eur" },
    ]);
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual({
      kind: "refund",
      refund: { id: "re_pending", amountCents: 20000, currency: "EUR" },
    });
  });

  it.each(["failed", "canceled"])("never reuses a %s refund", async (status) => {
    const stripe = fakeStripe([
      { id: "re_dead", status, bookingId: BOOKING, amount: 20000, currency: "eur" },
    ]);
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual(NEW_ATTEMPT);
    expect(stripe.create).toHaveBeenCalledTimes(1);
  });

  it("never reuses another booking's refund", async () => {
    const stripe = fakeStripe([
      { id: "re_other", status: "succeeded", bookingId: "other", amount: 20000, currency: "eur" },
    ]);
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual(NEW_ATTEMPT);
  });

  it("records a refund made in the Stripe dashboard without creating one", async () => {
    const stripe = fakeStripe(
      [
        { id: "re_dash", status: "succeeded", bookingId: null, amount: 19000, currency: "eur" },
        { id: "re_dead", status: "failed", bookingId: BOOKING, amount: 19000, currency: "eur" },
      ],
      { amount: 19000, amountRefunded: 19000, disputed: false },
    );
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual({
      kind: "refund",
      refund: { id: "re_dash", amountCents: 19000, currency: "EUR" },
    });
    expect(stripe.charge).toHaveBeenCalledWith("pi_1");
    expect(stripe.create).not.toHaveBeenCalled();
  });

  it("throws so the step retries when a refunded charge lists no live refund", async () => {
    const stripe = fakeStripe([], { amount: 19000, amountRefunded: 19000, disputed: false });
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).rejects.toThrow("no live refund");
    expect(stripe.create).not.toHaveBeenCalled();
  });

  it("makes no refund of a disputed charge", async () => {
    const stripe = fakeStripe([], { amount: 19000, amountRefunded: 0, disputed: true });
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual({
      kind: "disputed",
    });
    expect(stripe.create).not.toHaveBeenCalled();
  });

  it("refunds only the remainder of a partly refunded charge and records the total", async () => {
    const stripe = fakeStripe(
      [{ id: "re_dash", status: "succeeded", bookingId: null, amount: 5000, currency: "eur" }],
      { amount: 19000, amountRefunded: 5000, disputed: false },
    );
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual({
      kind: "refund",
      refund: { id: "re_new", amountCents: 19000, currency: "EUR" },
    });
    expect(stripe.create).toHaveBeenCalledTimes(1);
    expect(stripe.create).toHaveBeenCalledWith({
      paymentIntentId: "pi_1",
      bookingId: BOOKING,
      idempotencyKey: `booking-refund-${TARGET.paymentId}`,
      amount: 14000,
    });
  });

  it("throws so the step retries when the payment intent has no charge", async () => {
    const stripe = fakeStripe([], null);
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).rejects.toThrow("no charge");
    expect(stripe.create).not.toHaveBeenCalled();
  });

  it("lets a Stripe error propagate", async () => {
    const stripe = fakeStripe();
    stripe.create.mockRejectedValue(new Error("card_declined"));
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).rejects.toThrow("card_declined");
  });
});

describe("refundBooking", () => {
  it("returns nothing_to_refund and calls no Stripe when nothing is pending", async () => {
    const refund = vi.fn(async (): Promise<RefundAttempt> => NEW_ATTEMPT);
    const record = vi.fn(async (): Promise<RefundRecordOutcome> => "refunded");
    await expect(
      refundBooking({
        bookingId: BOOKING,
        findPending: async () => null,
        refund,
        record,
        recordDisputed: vi.fn(async () => true),
        log: vi.fn(),
      }),
    ).resolves.toEqual({ status: "nothing_to_refund" });
    expect(refund).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("refunds, then records Stripe's refund id, amount and currency on the payment", async () => {
    const refunded: RecordedRefund = { id: "re_1", amountCents: 19000, currency: "EUR" };
    const refund = vi.fn(async (target: PendingRefund): Promise<RefundAttempt> => {
      void target;
      return { kind: "refund", refund: refunded };
    });
    const record = vi.fn(async (paymentId: string, recorded: RecordedRefund) => {
      void paymentId;
      void recorded;
      return "refunded" as const;
    });
    const log = vi.fn();
    await expect(
      refundBooking({
        bookingId: BOOKING,
        findPending: async () => TARGET,
        refund,
        record,
        recordDisputed: vi.fn(async () => true),
        log,
      }),
    ).resolves.toEqual({ status: "refunded", refund_id: "re_1" });
    expect(refund).toHaveBeenCalledWith(TARGET);
    expect(record).toHaveBeenCalledWith(TARGET.paymentId, refunded);
    expect(log).toHaveBeenCalledWith("[bookings] refund refunded", {
      booking_id: BOOKING,
      payment_id: TARGET.paymentId,
    });
  });

  it("does not record when the refund fails, so the step retries", async () => {
    const record = vi.fn(async (): Promise<RefundRecordOutcome> => "refunded");
    await expect(
      refundBooking({
        bookingId: BOOKING,
        findPending: async () => TARGET,
        refund: async () => {
          throw new Error("stripe down");
        },
        record,
        recordDisputed: vi.fn(async () => true),
      }),
    ).rejects.toThrow("stripe down");
    expect(record).not.toHaveBeenCalled();
  });

  it("records a refund made in the Stripe dashboard once, with its id", async () => {
    const stripe = fakeStripe(
      [{ id: "re_dash", status: "succeeded", bookingId: null, amount: 19000, currency: "eur" }],
      { amount: 19000, amountRefunded: 19000, disputed: false },
    );
    const record = vi.fn(async (paymentId: string, recorded: RecordedRefund) => {
      void paymentId;
      void recorded;
      return "refunded" as const;
    });
    await expect(
      refundBooking({
        bookingId: BOOKING,
        findPending: async () => TARGET,
        refund: (target) => createOrReuseRefund(stripe, BOOKING, target),
        record,
        recordDisputed: vi.fn(async () => true),
        log: vi.fn(),
      }),
    ).resolves.toEqual({ status: "refunded", refund_id: "re_dash" });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(TARGET.paymentId, {
      id: "re_dash",
      amountCents: 19000,
      currency: "EUR",
    });
    expect(stripe.create).not.toHaveBeenCalled();
  });

  it("records a disputed charge instead of a refund", async () => {
    const stripe = fakeStripe([], { amount: 19000, amountRefunded: 0, disputed: true });
    const record = vi.fn(async (): Promise<RefundRecordOutcome> => "refunded");
    const recordDisputed = vi.fn(async (bookingId: string) => {
      void bookingId;
      return true;
    });
    const log = vi.fn();
    await expect(
      refundBooking({
        bookingId: BOOKING,
        findPending: async () => TARGET,
        refund: (target) => createOrReuseRefund(stripe, BOOKING, target),
        record,
        recordDisputed,
        log,
      }),
    ).resolves.toEqual({ status: "disputed" });
    expect(stripe.create).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(recordDisputed).toHaveBeenCalledTimes(1);
    expect(recordDisputed).toHaveBeenCalledWith(BOOKING);
    expect(log).toHaveBeenCalledWith("[bookings] refund disputed", {
      booking_id: BOOKING,
      payment_id: TARGET.paymentId,
    });
  });
});

describe("handleBookingRefundFailure", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("logs the booking id and records the failure", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const recordFailure = vi.fn(async (bookingId: string) => {
      void bookingId;
      return true;
    });
    await expect(
      handleBookingRefundFailure({ data: { booking_id: BOOKING }, recordFailure }),
    ).resolves.toEqual({ status: "recorded" });
    expect(recordFailure).toHaveBeenCalledWith(BOOKING);
    expect(errors).toHaveBeenCalledWith("[bookings] refund failed", { booking_id: BOOKING });
  });

  it("reports a payment that is no longer pending", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(
      handleBookingRefundFailure({
        data: { booking_id: BOOKING },
        recordFailure: async () => false,
      }),
    ).resolves.toEqual({ status: "not_pending" });
  });

  it("ignores invalid data", async () => {
    const recordFailure = vi.fn(async () => true);
    await expect(
      handleBookingRefundFailure({ data: { booking_id: "nope" }, recordFailure }),
    ).resolves.toEqual({ status: "invalid" });
    expect(recordFailure).not.toHaveBeenCalled();
  });
});

describe("booking-refund function config", () => {
  it("runs one refund per booking at a time", () => {
    expect(BOOKING_REFUND_CONCURRENCY).toEqual({ limit: 1, key: "event.data.booking_id" });
    expect(Object.keys(bookingRefundEventDataSchema.shape)).toContain("booking_id");
  });
});
