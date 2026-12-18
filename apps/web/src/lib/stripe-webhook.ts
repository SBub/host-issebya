import Stripe from "stripe";
import {
  BILLING_STRIPE_EVENT,
  stripeEventId,
  type BillingStripeEventData,
  type SendBillingEvent,
} from "@/lib/billing-events";
import {
  BOOKING_STRIPE_EVENT,
  bookingStripeEventId,
  sendBookingEvent,
  type BookingStripeEventData,
  type SendBookingEvent,
} from "@/lib/booking-events";
import { isUuid } from "@/lib/uuid";

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) {
    return null;
  }
  return typeof value === "string" ? value : value.id;
}

function uuidOrNull(value: string | null | undefined): string | null {
  return value && isUuid(value) ? value : null;
}

function isoFromUnix(seconds: number | null | undefined): string | null {
  return typeof seconds === "number" ? new Date(seconds * 1000).toISOString() : null;
}

// Since API version 2025-03-31.basil the period end lives on the subscription items; the
// top-level field is read only when an older payload still carries it.
function periodEnd(subscription: Stripe.Subscription): string | null {
  const fromItem = subscription.items?.data?.[0]?.current_period_end;
  const legacy = (subscription as { current_period_end?: number }).current_period_end;
  return isoFromUnix(fromItem ?? legacy);
}

// The handled Stripe events as the small record the billing job applies, else null.
export function normalizeStripeEvent(event: Stripe.Event): BillingStripeEventData | null {
  const created = new Date(event.created * 1000).toISOString();
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      if (session.mode !== "subscription") {
        return null;
      }
      const paid =
        session.payment_status === "paid" || session.payment_status === "no_payment_required";
      const subscriptionId = idOf(session.subscription);
      return {
        event_id: event.id,
        type: event.type,
        created,
        customer_id: idOf(session.customer),
        // Not paid yet (an asynchronous method): the database only links the customer.
        subscription_id: paid ? subscriptionId : null,
        status: paid && subscriptionId ? "active" : null,
        current_period_end: null,
        cancel_at_period_end: false,
        tenant_hint: uuidOrNull(session.client_reference_id),
        object_id: session.id,
      };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const subscription = event.data.object;
      return {
        event_id: event.id,
        type: event.type,
        created,
        customer_id: idOf(subscription.customer),
        subscription_id: subscription.id,
        status: subscription.status,
        current_period_end: periodEnd(subscription),
        cancel_at_period_end: subscription.cancel_at_period_end === true,
        tenant_hint: uuidOrNull(subscription.metadata?.tenant_id),
        object_id: subscription.id,
      };
    }
    default:
      return null;
  }
}

// A booking's Checkout (mode payment) as the record the booking job applies: a paid completion
// (the job confirms) or an expiry (the job releases the hold). An unpaid completion is ignored
// with a log line; anything else, or a session without our booking id, is null.
export function normalizeBookingPaymentEvent(
  event: Stripe.Event,
): { data: BookingStripeEventData } | { ignore: "unpaid" } | null {
  if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.expired") {
    return null;
  }
  const session = event.data.object;
  if (session.mode !== "payment") {
    return null;
  }
  const bookingId = uuidOrNull(session.metadata?.booking_id);
  if (!bookingId) {
    return null;
  }
  const created = new Date(event.created * 1000).toISOString();
  if (event.type === "checkout.session.expired") {
    return {
      data: {
        event_id: event.id,
        type: event.type,
        created,
        checkout_session_id: session.id,
        booking_id: bookingId,
      },
    };
  }
  if (session.payment_status !== "paid") {
    return { ignore: "unpaid" };
  }
  const paymentIntentId = idOf(session.payment_intent);
  const amountTotal = session.amount_total;
  if (
    !paymentIntentId ||
    typeof amountTotal !== "number" ||
    !Number.isInteger(amountTotal) ||
    !session.currency
  ) {
    return null;
  }
  return {
    data: {
      event_id: event.id,
      type: event.type,
      created,
      checkout_session_id: session.id,
      booking_id: bookingId,
      payment_intent_id: paymentIntentId,
      amount_total: amountTotal,
      // Stripe sends lowercase; payment.currency is uppercase.
      currency: session.currency.toUpperCase(),
    },
  };
}

export type WebhookResult = { status: number; body: { received: boolean; message?: string } };

// Verifies the signature over the raw body, then hands the event to the billing job or, for a
// booking's paid or expired Checkout, to the booking job. Stripe retries anything but a 2xx, so a
// missing secret or a failed send answers 500.
export async function handleStripeWebhook({
  body,
  signature,
  secret,
  send,
  sendBooking = sendBookingEvent,
}: {
  body: string;
  signature: string | null;
  secret: string | undefined;
  send: SendBillingEvent;
  sendBooking?: SendBookingEvent;
}): Promise<WebhookResult> {
  if (!secret) {
    console.error("[stripe-webhook] STRIPE_WEBHOOK_SECRET is not set");
    return { status: 500, body: { received: false, message: "not configured" } };
  }
  if (!signature) {
    return { status: 400, body: { received: false, message: "invalid signature" } };
  }
  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(body, signature, secret);
  } catch {
    return { status: 400, body: { received: false, message: "invalid signature" } };
  }

  const data = normalizeStripeEvent(event);
  if (!data) {
    return handleBookingEvent(event, sendBooking);
  }
  try {
    await send({ id: stripeEventId(event.id), name: BILLING_STRIPE_EVENT, data });
  } catch (err) {
    console.error("[stripe-webhook] could not hand the event to the billing job", {
      event_id: event.id,
      error: err instanceof Error ? err.name : "unknown",
    });
    return { status: 500, body: { received: false, message: "retry" } };
  }
  return { status: 200, body: { received: true } };
}

async function handleBookingEvent(
  event: Stripe.Event,
  sendBooking: SendBookingEvent,
): Promise<WebhookResult> {
  const booking = normalizeBookingPaymentEvent(event);
  if (!booking) {
    return { status: 200, body: { received: true, message: "ignored" } };
  }
  if ("ignore" in booking) {
    console.warn("[stripe-webhook] booking checkout completed but not paid", {
      event_id: event.id,
      checkout_session_id:
        event.type === "checkout.session.completed" ? event.data.object.id : null,
    });
    return { status: 200, body: { received: true, message: "ignored" } };
  }
  try {
    await sendBooking({
      id: bookingStripeEventId(event.id),
      name: BOOKING_STRIPE_EVENT,
      data: booking.data,
    });
  } catch (err) {
    console.error("[stripe-webhook] could not hand the event to the booking job", {
      event_id: event.id,
      error: err instanceof Error ? err.name : "unknown",
    });
    return { status: 500, body: { received: false, message: "retry" } };
  }
  return { status: 200, body: { received: true } };
}
