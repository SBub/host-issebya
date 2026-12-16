import type { SupabaseClient } from "@supabase/supabase-js";
import { NonRetriableError } from "inngest";
import { inngest } from "@/lib/inngest";
import { createAdminClient } from "@/lib/supabase";
import { BILLING_STRIPE_EVENT, billingStripeEventDataSchema } from "@/billing/events";

// Applies a verified Stripe Billing event (issue #60). apps/web verifies the signature and hands
// the event over; the database applies it in one transaction, idempotent on the Stripe event id
// and order safe (public.apply_stripe_event). Service role because billing is a cross-tenant
// system job (docs/design/multi-tenant.md D4), as reservation-sweeper.ts.

export type StripeEventOutcome = "applied" | "duplicate" | "stale" | "unknown_customer" | "ignored";

const OUTCOMES: readonly string[] = [
  "applied",
  "duplicate",
  "stale",
  "unknown_customer",
  "ignored",
];

// The named parameters of public.apply_stripe_event.
export interface ApplyStripeEventArgs {
  event_id: string;
  event_type: string;
  event_created: string;
  customer_id: string | null;
  subscription_id: string | null;
  subscription_status: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  tenant_hint: string | null;
}

type Log = (message: string, fields: Record<string, unknown>) => void;

const defaultLog: Log = (message, fields) => console.warn(message, fields);

export async function applyBillingEvent({
  data,
  apply,
  log = defaultLog,
}: {
  data: unknown;
  apply: (args: ApplyStripeEventArgs) => Promise<StripeEventOutcome>;
  log?: Log;
}): Promise<StripeEventOutcome> {
  const parsed = billingStripeEventDataSchema.safeParse(data);
  if (!parsed.success) {
    throw new NonRetriableError("[billing] invalid billing/stripe-event.received data");
  }
  const event = parsed.data;
  const outcome = await apply({
    event_id: event.event_id,
    event_type: event.type,
    event_created: event.created,
    customer_id: event.customer_id,
    subscription_id: event.subscription_id,
    subscription_status: event.status,
    current_period_end: event.current_period_end,
    cancel_at_period_end: event.cancel_at_period_end,
    tenant_hint: event.tenant_hint,
  });
  if (outcome === "unknown_customer" || outcome === "stale") {
    log(`[billing] stripe event ${outcome}`, {
      event_id: event.event_id,
      type: event.type,
      customer_id: event.customer_id,
    });
  }
  return outcome;
}

// Throws on a database error so Inngest retries; the stripe_event primary key makes a retry safe.
export async function applyStripeEventRpc(
  client: SupabaseClient,
  args: ApplyStripeEventArgs,
): Promise<StripeEventOutcome> {
  const { data, error } = await client.rpc("apply_stripe_event", args);
  if (error) {
    throw new Error(`[billing] apply_stripe_event failed: ${error.message}`);
  }
  if (typeof data !== "string" || !OUTCOMES.includes(data)) {
    throw new Error(`[billing] apply_stripe_event returned ${JSON.stringify(data)}`);
  }
  return data as StripeEventOutcome;
}

// One run per Stripe customer at a time, so the first customer link never races (issue #85).
export const STRIPE_BILLING_CONCURRENCY: { limit: number; key: string } = {
  limit: 1,
  key: "event.data.customer_id",
};

export const stripeBillingEventFunction = inngest.createFunction(
  {
    id: "stripe-billing-event",
    triggers: [{ event: BILLING_STRIPE_EVENT }],
    concurrency: STRIPE_BILLING_CONCURRENCY,
  },
  async ({ event, step }) =>
    applyBillingEvent({
      data: event.data,
      apply: (args) =>
        step.run("apply-stripe-event", () => applyStripeEventRpc(createAdminClient(), args)),
    }),
);
