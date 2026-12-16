import Stripe from "stripe";
import {
  BILLING_STRIPE_EVENT,
  stripeEventId,
  type BillingStripeEventData,
  type SendBillingEvent,
} from "@/lib/billing-events";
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

export type WebhookResult = { status: number; body: { received: boolean; message?: string } };

// Verifies the signature over the raw body, then hands the event to the billing job. Stripe
// retries anything but a 2xx, so a missing secret or a failed send answers 500.
export async function handleStripeWebhook({
  body,
  signature,
  secret,
  send,
}: {
  body: string;
  signature: string | null;
  secret: string | undefined;
  send: SendBillingEvent;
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
    return { status: 200, body: { received: true, message: "ignored" } };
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
