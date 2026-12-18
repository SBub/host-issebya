import { z } from "zod";

// LANDMINE: apps/web/src/lib/booking-events.ts sends this event (name, id rule
// `stripe-booking-<evt_id>` and data shape) from the verified Stripe webhook. Change both together.
export const BOOKING_STRIPE_EVENT = "booking/stripe-event.received";

export const bookingStripeEventDataSchema = z.object({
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
