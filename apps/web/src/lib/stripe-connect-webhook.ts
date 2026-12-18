import Stripe from "stripe";
import {
  CONNECT_ACCOUNT_UPDATED,
  type ConnectAccountUpdatedData,
  type SendConnectEvent,
} from "@/lib/connect-events";
import { stripeEventId } from "@/lib/billing-events";
import type { WebhookResult } from "@/lib/stripe-webhook";
import { isUuid } from "@/lib/uuid";

function uuidOrNull(value: string | null | undefined): string | null {
  return value && isUuid(value) ? value : null;
}

// A Connect account.updated as the small record the agent applies, else null. The readiness
// mapping matches the agent's accountReadiness (src/connect/stripe-connect-account.ts).
function normalizeConnectEvent(event: Stripe.Event): ConnectAccountUpdatedData | null {
  if (event.type !== "account.updated") {
    return null;
  }
  const account = event.data.object;
  return {
    event_id: event.id,
    created: new Date(event.created * 1000).toISOString(),
    account_id: account.id,
    tenant_hint: uuidOrNull(account.metadata?.tenant_id),
    transfers_active: account.capabilities?.transfers === "active",
    payouts_enabled: account.payouts_enabled === true,
    details_submitted: account.details_submitted === true,
    disabled_reason: account.requirements?.disabled_reason ?? null,
  };
}

// Verifies the signature over the raw body, then hands the event to the agent's Connect job.
// Stripe retries anything but a 2xx, so a missing secret or a failed send answers 500.
export async function handleStripeConnectWebhook({
  body,
  signature,
  secret,
  send,
}: {
  body: string;
  signature: string | null;
  secret: string | undefined;
  send: SendConnectEvent;
}): Promise<WebhookResult> {
  if (!secret) {
    console.error("[stripe-connect-webhook] STRIPE_CONNECT_WEBHOOK_SECRET is not set");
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

  const data = normalizeConnectEvent(event);
  if (!data) {
    return { status: 200, body: { received: true, message: "ignored" } };
  }
  try {
    await send({ id: stripeEventId(event.id), name: CONNECT_ACCOUNT_UPDATED, data });
  } catch (err) {
    console.error("[stripe-connect-webhook] could not hand the event to the Connect job", {
      event_id: event.id,
      error: err instanceof Error ? err.name : "unknown",
    });
    return { status: 500, body: { received: false, message: "retry" } };
  }
  return { status: 200, body: { received: true } };
}
