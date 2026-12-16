import { z } from "zod";

// LANDMINE: apps/web/src/lib/billing-events.ts sends this event (name, id rule `stripe-<evt_id>`
// and data shape) from the verified Stripe webhook. Change both together.
export const BILLING_STRIPE_EVENT = "billing/stripe-event.received";

// The statuses public.tenant_subscription accepts; a new Stripe status fails here, not in the
// database.
const SUBSCRIPTION_STATUSES = [
  "incomplete",
  "incomplete_expired",
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
  "paused",
] as const;

export const billingStripeEventDataSchema = z.object({
  event_id: z.string().startsWith("evt_"),
  type: z.enum([
    "checkout.session.completed",
    "customer.subscription.created",
    "customer.subscription.updated",
    "customer.subscription.deleted",
  ]),
  created: z.iso.datetime(),
  customer_id: z.string().min(1).nullable(),
  subscription_id: z.string().min(1).nullable(),
  status: z.enum(SUBSCRIPTION_STATUSES).nullable(),
  current_period_end: z.iso.datetime().nullable(),
  cancel_at_period_end: z.boolean(),
  // z.guid(): any 8-4-4-4-12 hex id, as Postgres accepts.
  tenant_hint: z.guid().nullable(),
  object_id: z.string(),
});
