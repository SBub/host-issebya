import { Inngest } from "inngest";

// LANDMINE: apps/guest-communication-agent/src/billing/events.ts receives this event (name, id rule
// and data shape) and applies it with apply_stripe_event. Change both together.
export const BILLING_STRIPE_EVENT = "billing/stripe-event.received";

export function stripeEventId(eventId: string): string {
  return `stripe-${eventId}`;
}

type HandledStripeEventType =
  | "checkout.session.completed"
  | "customer.subscription.created"
  | "customer.subscription.updated"
  | "customer.subscription.deleted";

// Ids and the subscription state only: never the raw payload, never card data.
export type BillingStripeEventData = {
  event_id: string;
  type: HandledStripeEventType;
  // ISO 8601, from Stripe's event.created (one second resolution).
  created: string;
  customer_id: string | null;
  subscription_id: string | null;
  status: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  tenant_hint: string | null;
  object_id: string;
};

export type BillingStripeEvent = {
  id: string;
  name: typeof BILLING_STRIPE_EVENT;
  data: BillingStripeEventData;
};

export type SendBillingEvent = (event: BillingStripeEvent) => Promise<unknown>;

// Built at call time so env is read per call and `next build` passes without env.
export async function sendBillingEvent(event: BillingStripeEvent): Promise<unknown> {
  return new Inngest({ id: "host-issebya-web" }).send(event);
}
