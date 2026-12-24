import { z } from "zod";

// LANDMINE: apps/web/src/lib/booking-events.ts sends this event (name, id rule
// `stripe-booking-<evt_id>` and data shape) from the verified Stripe webhook. Change both together.
export const BOOKING_STRIPE_EVENT = "booking/stripe-event.received";

const checkoutCompletedSchema = z.object({
  event_id: z.string().startsWith("evt_"),
  type: z.literal("checkout.session.completed"),
  created: z.iso.datetime(),
  checkout_session_id: z.string().startsWith("cs_"),
  // z.guid(): any 8-4-4-4-12 hex id, as Postgres accepts.
  booking_id: z.guid(),
  payment_intent_id: z.string().startsWith("pi_"),
  // Integer cents.
  amount_total: z.number().int().nonnegative(),
  // Uppercase, as payment.currency stores it.
  currency: z.string().regex(/^[A-Z]{3}$/),
});

const checkoutExpiredSchema = z.object({
  event_id: z.string().startsWith("evt_"),
  type: z.literal("checkout.session.expired"),
  created: z.iso.datetime(),
  checkout_session_id: z.string().startsWith("cs_"),
  booking_id: z.guid(),
});

export const bookingStripeEventDataSchema = z.discriminatedUnion("type", [
  checkoutCompletedSchema,
  checkoutExpiredSchema,
]);

// Sent by the webhook job and the hold sweeper when a payment became refund_pending, and by
// apps/web/src/lib/booking-refund-events.ts after a host cancel (LANDMINE: same name, first-send id
// rule booking-refund-<booking_id> and data shape there; change both together). Only the sweeper's
// re-sends add -resend-<n>.
export const BOOKING_REFUND_EVENT = "booking/refund.requested";

export const bookingRefundEventDataSchema = z.object({ booking_id: z.guid() });

export interface BookingRefundEvent {
  id: string;
  name: typeof BOOKING_REFUND_EVENT;
  data: { booking_id: string };
}

// One first refund request per booking: Inngest drops a second event with the same id for 24
// hours. A re-send (claim_stale_refunds counts them in payment.refund_resends) gets its own id
// booking-refund-<booking_id>-resend-<n>, or Inngest would drop it too.
export function bookingRefundEvent(bookingId: string, resend?: number): BookingRefundEvent {
  return {
    id:
      resend === undefined
        ? `booking-refund-${bookingId}`
        : `booking-refund-${bookingId}-resend-${resend}`,
    name: BOOKING_REFUND_EVENT,
    data: { booking_id: bookingId },
  };
}
