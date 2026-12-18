import { Inngest } from "inngest";

// LANDMINE: apps/guest-communication-agent/src/bookings/events.ts receives this event (name, id
// rule and data shape) and applies it with apply_booking_payment_event (completed) or
// release_booking_hold_system (expired). Change both together.
export const BOOKING_STRIPE_EVENT = "booking/stripe-event.received";

export function bookingStripeEventId(eventId: string): string {
  return `stripe-booking-${eventId}`;
}

// Ids and amounts only: never the raw payload, the session URL or card data.
export type BookingStripeEventData = BookingPaymentCompletedData | BookingCheckoutExpiredData;

type BookingPaymentCompletedData = {
  event_id: string;
  type: "checkout.session.completed";
  // ISO 8601, from Stripe's event.created (one second resolution).
  created: string;
  checkout_session_id: string;
  booking_id: string;
  payment_intent_id: string;
  // Integer cents.
  amount_total: number;
  // Uppercase ISO 4217, as payment.currency stores it.
  currency: string;
};

type BookingCheckoutExpiredData = {
  event_id: string;
  type: "checkout.session.expired";
  // ISO 8601, from Stripe's event.created.
  created: string;
  checkout_session_id: string;
  booking_id: string;
};

export type BookingStripeEvent = {
  id: string;
  name: typeof BOOKING_STRIPE_EVENT;
  data: BookingStripeEventData;
};

export type SendBookingEvent = (event: BookingStripeEvent) => Promise<unknown>;

// Built at call time so env is read per call and `next build` passes without env.
export async function sendBookingEvent(event: BookingStripeEvent): Promise<unknown> {
  return new Inngest({ id: "host-issebya-web" }).send(event);
}
