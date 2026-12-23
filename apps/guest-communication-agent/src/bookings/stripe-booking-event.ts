import type { SupabaseClient } from "@supabase/supabase-js";
import { NonRetriableError } from "inngest";
import { sendBookingPaid } from "@/analytics/booking-paid";
import {
  type ReleaseArgs,
  type ReleaseOutcome,
  bookingOfCheckoutSessionRpc,
  releaseBookingHoldSystemRpc,
} from "@/bookings/booking-db";
import {
  BOOKING_STRIPE_EVENT,
  type BookingRefundEvent,
  bookingRefundEvent,
  bookingStripeEventDataSchema,
} from "@/bookings/events";
import { inngest } from "@/lib/inngest";
import { createAdminClient } from "@/lib/supabase";
import { agentStripe } from "@/stripe/client";

// The booking's Checkout events (issues #163, #164, docs/design/multi-tenant.md D4, D5). apps/web
// verifies the webhook (mode payment) and hands the event over. A paid completion: this job reads
// the charge id from Stripe and the database applies the event in one transaction, idempotent on
// the Stripe event id (public.apply_booking_payment_event); refund_required starts the refund of
// the booking that owns the session's payment (public.booking_of_checkout_session), which can
// differ from the session's metadata booking (issue #205). An expiry releases the hold (public.release_booking_hold_system). Service role because Stripe-driven
// writes are cross-tenant system jobs (D4), as stripe-billing-event.ts.

export type BookingPaymentOutcome =
  | "duplicate"
  | "confirmed"
  | "already_confirmed"
  | "reconfirmed"
  | "refund_required"
  | "already_refunded"
  | "unknown_booking";

type BookingStripeEventOutcome = BookingPaymentOutcome | ReleaseOutcome;

const OUTCOMES: readonly string[] = [
  "duplicate",
  "confirmed",
  "already_confirmed",
  "reconfirmed",
  "refund_required",
  "already_refunded",
  "unknown_booking",
];

// The named parameters of public.apply_booking_payment_event.
export interface ApplyBookingPaymentEventArgs {
  event_id: string;
  event_type: string;
  event_created: string;
  checkout_session_id: string;
  booking_id: string;
  payment_intent_id: string;
  charge_id: string | null;
  amount_total: number;
  currency: string;
}

type Log = (message: string, fields: Record<string, unknown>) => void;

const defaultLog: Log = (message, fields) => console.info(message, fields);
const defaultWarn: Log = (message, fields) => console.warn(message, fields);

// The outcomes of the one delivery that confirmed the booking. A repeated webhook gives duplicate or
// already_confirmed, so booking_paid is counted once.
const PAID_OUTCOMES: readonly string[] = ["confirmed", "reconfirmed"];

const WARN_OUTCOMES: readonly string[] = ["unknown_booking", "refund_required"];

export async function applyBookingPaymentEvent({
  data,
  retrieveChargeId,
  apply,
  release,
  refundTarget,
  requestRefund,
  trackPaid,
  log = defaultLog,
  warn = defaultWarn,
}: {
  data: unknown;
  retrieveChargeId: (paymentIntentId: string) => Promise<string | null>;
  apply: (args: ApplyBookingPaymentEventArgs) => Promise<BookingPaymentOutcome>;
  release: (args: ReleaseArgs) => Promise<ReleaseOutcome>;
  refundTarget: (checkoutSessionId: string) => Promise<string | null>;
  requestRefund: (event: BookingRefundEvent) => Promise<unknown>;
  // Product analytics only: runs last, and its failure never changes the outcome.
  trackPaid: (bookingId: string, paidAt: string) => Promise<unknown>;
  log?: Log;
  warn?: Log;
}): Promise<BookingStripeEventOutcome> {
  const parsed = bookingStripeEventDataSchema.safeParse(data);
  if (!parsed.success) {
    throw new NonRetriableError(`[bookings] invalid ${BOOKING_STRIPE_EVENT} data`);
  }
  const event = parsed.data;
  const fields = {
    event_id: event.event_id,
    booking_id: event.booking_id,
    checkout_session_id: event.checkout_session_id,
  };

  let outcome: BookingStripeEventOutcome;
  if (event.type === "checkout.session.expired") {
    outcome = await release({
      booking_id: event.booking_id,
      reason: "session_expired",
      event_id: event.event_id,
      checkout_session_id: event.checkout_session_id,
    });
  } else {
    const chargeId = await retrieveChargeId(event.payment_intent_id);
    outcome = await apply({
      event_id: event.event_id,
      event_type: event.type,
      event_created: event.created,
      checkout_session_id: event.checkout_session_id,
      booking_id: event.booking_id,
      payment_intent_id: event.payment_intent_id,
      charge_id: chargeId,
      amount_total: event.amount_total,
      currency: event.currency,
    });
    if (outcome === "refund_required") {
      const target = (await refundTarget(event.checkout_session_id)) ?? event.booking_id;
      await requestRefund(bookingRefundEvent(target));
    }
  }

  const write = WARN_OUTCOMES.includes(outcome) ? warn : log;
  write(`[bookings] stripe booking event ${outcome}`, fields);

  if (PAID_OUTCOMES.includes(outcome)) {
    try {
      await trackPaid(event.booking_id, event.created);
    } catch (error) {
      warn("[analytics] booking_paid failed", {
        booking_id: event.booking_id,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  return outcome;
}

// The payment intent's latest charge id, null when it has none yet. Stripe errors propagate so
// Inngest retries the step.
export async function retrieveLatestChargeId(paymentIntentId: string): Promise<string | null> {
  const intent = await agentStripe().paymentIntents.retrieve(paymentIntentId, {
    expand: ["latest_charge"],
  });
  const charge = intent.latest_charge;
  return typeof charge === "string" ? charge : (charge?.id ?? null);
}

// Throws on a database error so Inngest retries; the stripe_event primary key makes a retry safe.
export async function applyBookingPaymentEventRpc(
  client: SupabaseClient,
  args: ApplyBookingPaymentEventArgs,
): Promise<BookingPaymentOutcome> {
  const { data, error } = await client.rpc("apply_booking_payment_event", args);
  if (error) {
    throw new Error(`[bookings] apply_booking_payment_event failed: ${error.message}`);
  }
  if (typeof data !== "string" || !OUTCOMES.includes(data)) {
    throw new Error(`[bookings] apply_booking_payment_event returned ${JSON.stringify(data)}`);
  }
  return data as BookingPaymentOutcome;
}

// One run per booking at a time, so two events of one booking never race in the job.
export const STRIPE_BOOKING_CONCURRENCY: { limit: number; key: string } = {
  limit: 1,
  key: "event.data.booking_id",
};

export const stripeBookingEventFunction = inngest.createFunction(
  {
    id: "stripe-booking-event",
    triggers: [{ event: BOOKING_STRIPE_EVENT }],
    concurrency: STRIPE_BOOKING_CONCURRENCY,
  },
  async ({ event, step }) =>
    applyBookingPaymentEvent({
      data: event.data,
      retrieveChargeId: (id) => step.run("charge", () => retrieveLatestChargeId(id)),
      apply: (args) =>
        step.run("apply", () => applyBookingPaymentEventRpc(createAdminClient(), args)),
      release: (args) =>
        step.run("release", () => releaseBookingHoldSystemRpc(createAdminClient(), args)),
      refundTarget: (id) =>
        step.run("refund-target", () => bookingOfCheckoutSessionRpc(createAdminClient(), id)),
      requestRefund: (refund) => step.sendEvent("request-refund", refund),
      // A step, so a replay of the run does not send again.
      trackPaid: (bookingId, paidAt) =>
        step.run("analytics-booking-paid", () => sendBookingPaid({ bookingId, paidAt })),
    }),
);
