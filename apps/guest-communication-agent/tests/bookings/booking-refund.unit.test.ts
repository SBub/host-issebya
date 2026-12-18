import { afterEach, describe, expect, it, vi } from "vitest";
import type { PendingRefund, RecordedRefund, RefundRecordOutcome } from "@/bookings/booking-db";
import {
  BOOKING_REFUND_CONCURRENCY,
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

function fakeStripe(existing: RefundSummary[] = []) {
  const stripe = {
    list: vi.fn(async (paymentIntentId: string) => {
      void paymentIntentId;
      return existing;
    }),
    create: vi.fn(async (args: Parameters<RefundStripe["create"]>[0]) => {
      void args;
      return { id: "re_new", amount: 19000, currency: "eur" };
    }),
  };
  return stripe;
}

const NEW_REFUND: RecordedRefund = { id: "re_new", amountCents: 19000, currency: "EUR" };

describe("createOrReuseRefund", () => {
  it("creates a refund with the idempotency key, reason and booking id", async () => {
    const stripe = fakeStripe();
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual(NEW_REFUND);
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
      id: "re_old",
      amountCents: 20000,
      currency: "EUR",
    });
    expect(stripe.create).not.toHaveBeenCalled();
  });

  it("reuses a pending refund too", async () => {
    const stripe = fakeStripe([
      { id: "re_pending", status: "pending", bookingId: BOOKING, amount: 20000, currency: "eur" },
    ]);
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual({
      id: "re_pending",
      amountCents: 20000,
      currency: "EUR",
    });
  });

  it.each(["failed", "canceled"])("never reuses a %s refund", async (status) => {
    const stripe = fakeStripe([
      { id: "re_dead", status, bookingId: BOOKING, amount: 20000, currency: "eur" },
    ]);
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual(NEW_REFUND);
    expect(stripe.create).toHaveBeenCalledTimes(1);
  });

  it("never reuses another booking's refund", async () => {
    const stripe = fakeStripe([
      { id: "re_other", status: "succeeded", bookingId: "other", amount: 20000, currency: "eur" },
    ]);
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).resolves.toEqual(NEW_REFUND);
  });

  it("lets a Stripe error propagate", async () => {
    const stripe = fakeStripe();
    stripe.create.mockRejectedValue(new Error("card_declined"));
    await expect(createOrReuseRefund(stripe, BOOKING, TARGET)).rejects.toThrow("card_declined");
  });
});

describe("refundBooking", () => {
  it("returns nothing_to_refund and calls no Stripe when nothing is pending", async () => {
    const refund = vi.fn(async (): Promise<RecordedRefund> => NEW_REFUND);
    const record = vi.fn(async (): Promise<RefundRecordOutcome> => "refunded");
    await expect(
      refundBooking({
        bookingId: BOOKING,
        findPending: async () => null,
        refund,
        record,
        log: vi.fn(),
      }),
    ).resolves.toEqual({ status: "nothing_to_refund" });
    expect(refund).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("refunds, then records Stripe's refund id, amount and currency on the payment", async () => {
    const refunded: RecordedRefund = { id: "re_1", amountCents: 19000, currency: "EUR" };
    const refund = vi.fn(async (target: PendingRefund) => {
      void target;
      return refunded;
    });
    const record = vi.fn(async (paymentId: string, recorded: RecordedRefund) => {
      void paymentId;
      void recorded;
      return "refunded" as const;
    });
    const log = vi.fn();
    await expect(
      refundBooking({ bookingId: BOOKING, findPending: async () => TARGET, refund, record, log }),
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
      }),
    ).rejects.toThrow("stripe down");
    expect(record).not.toHaveBeenCalled();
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
