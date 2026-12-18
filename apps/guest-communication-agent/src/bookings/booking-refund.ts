import { NonRetriableError } from "inngest";
import {
  type PendingRefund,
  type RefundRecordOutcome,
  pendingBookingRefundRpc,
  recordBookingRefundFailureRpc,
  recordBookingRefundRpc,
} from "@/bookings/booking-db";
import { BOOKING_REFUND_EVENT, bookingRefundEventDataSchema } from "@/bookings/events";
import { inngest } from "@/lib/inngest";
import { createAdminClient } from "@/lib/supabase";
import { agentStripe } from "@/stripe/client";

// The full refund of a payment that became refund_pending (issue #164, docs/design/multi-tenant.md
// D5): late payment for nights another guest took, a cancelled booking, or a mismatching session.
// Sent by stripe-booking-event.ts and hold-sweeper.ts. Ids only in logs.

export interface RefundSummary {
  id: string;
  status: string | null;
  bookingId: string | null;
}

export interface RefundStripe {
  list: (paymentIntentId: string) => Promise<RefundSummary[]>;
  create: (args: {
    paymentIntentId: string;
    bookingId: string;
    idempotencyKey: string;
  }) => Promise<string>;
}

export type RefundBookingResult =
  { status: "nothing_to_refund" } | { status: RefundRecordOutcome; refund_id: string };

type Log = (message: string, fields: Record<string, unknown>) => void;

const defaultLog: Log = (message, fields) => console.info(message, fields);

const DEAD_REFUND_STATUSES: readonly string[] = ["failed", "canceled"];

// LANDMINE: Stripe keeps an idempotency key for 24 hours only; a retry after that would create a
// second refund, so an existing live refund of this booking is reused first.
export async function createOrReuseRefund(
  stripe: RefundStripe,
  bookingId: string,
  target: PendingRefund,
): Promise<string> {
  const existing = (await stripe.list(target.paymentIntentId)).find(
    (refund) =>
      refund.bookingId === bookingId && !DEAD_REFUND_STATUSES.includes(refund.status ?? ""),
  );
  if (existing) {
    return existing.id;
  }
  return stripe.create({
    paymentIntentId: target.paymentIntentId,
    bookingId,
    idempotencyKey: `booking-refund-${target.paymentId}`,
  });
}

function liveRefundStripe(): RefundStripe {
  return {
    list: async (paymentIntentId) => {
      const refunds = await agentStripe().refunds.list({
        payment_intent: paymentIntentId,
        limit: 100,
      });
      return refunds.data.map((refund) => ({
        id: refund.id,
        status: refund.status,
        bookingId: refund.metadata?.booking_id ?? null,
      }));
    },
    create: async ({ paymentIntentId, bookingId, idempotencyKey }) => {
      const refund = await agentStripe().refunds.create(
        {
          payment_intent: paymentIntentId,
          reason: "requested_by_customer",
          metadata: { booking_id: bookingId },
        },
        { idempotencyKey },
      );
      return refund.id;
    },
  };
}

export async function refundBooking({
  bookingId,
  findPending,
  refund,
  record,
  log = defaultLog,
}: {
  bookingId: string;
  findPending: (bookingId: string) => Promise<PendingRefund | null>;
  refund: (target: PendingRefund) => Promise<string>;
  record: (paymentId: string, refundId: string) => Promise<RefundRecordOutcome>;
  log?: Log;
}): Promise<RefundBookingResult> {
  const target = await findPending(bookingId);
  if (!target) {
    log("[bookings] refund nothing_to_refund", { booking_id: bookingId });
    return { status: "nothing_to_refund" };
  }
  const refundId = await refund(target);
  const status = await record(target.paymentId, refundId);
  log(`[bookings] refund ${status}`, { booking_id: bookingId, payment_id: target.paymentId });
  return { status, refund_id: refundId };
}

export async function handleBookingRefundFailure({
  data,
  recordFailure,
}: {
  data: unknown;
  recordFailure: (bookingId: string) => Promise<boolean>;
}): Promise<{ status: "recorded" | "not_pending" | "invalid" }> {
  const parsed = bookingRefundEventDataSchema.safeParse(data);
  if (!parsed.success) {
    return { status: "invalid" };
  }
  console.error("[bookings] refund failed", { booking_id: parsed.data.booking_id });
  return { status: (await recordFailure(parsed.data.booking_id)) ? "recorded" : "not_pending" };
}

export const BOOKING_REFUND_CONCURRENCY: { limit: number; key: string } = {
  limit: 1,
  key: "event.data.booking_id",
};

export const bookingRefundFunction = inngest.createFunction(
  {
    id: "booking-refund",
    triggers: [{ event: BOOKING_REFUND_EVENT }],
    concurrency: BOOKING_REFUND_CONCURRENCY,
    retries: 4,
    onFailure: async ({ event, step }) =>
      handleBookingRefundFailure({
        data: event.data.event.data,
        recordFailure: (bookingId) =>
          step.run("record-refund-failure", () =>
            recordBookingRefundFailureRpc(createAdminClient(), bookingId),
          ),
      }),
  },
  async ({ event, step }) => {
    const parsed = bookingRefundEventDataSchema.safeParse(event.data);
    if (!parsed.success) {
      throw new NonRetriableError(`[bookings] invalid ${BOOKING_REFUND_EVENT} data`);
    }
    return refundBooking({
      bookingId: parsed.data.booking_id,
      findPending: (bookingId) =>
        step.run("target", () => pendingBookingRefundRpc(createAdminClient(), bookingId)),
      refund: (target) =>
        step.run("refund", () =>
          createOrReuseRefund(liveRefundStripe(), parsed.data.booking_id, target),
        ),
      record: (paymentId, refundId) =>
        step.run("record-refund", () =>
          recordBookingRefundRpc(createAdminClient(), paymentId, refundId),
        ),
    });
  },
);
