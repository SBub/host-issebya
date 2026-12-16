import Stripe from "stripe";

// Signed Stripe webhook payloads for unit tests. Never calls Stripe.

export const TEST_WEBHOOK_SECRET = "whsec_test_fake";
export const TEST_TENANT = "00000000-0000-0000-0000-00000000000a";

export function checkoutCompleted(
  overrides: { id?: string; payment_status?: string; mode?: string } = {},
): string {
  return JSON.stringify({
    id: overrides.id ?? "evt_checkout_1",
    object: "event",
    type: "checkout.session.completed",
    created: 1_796_000_000,
    data: {
      object: {
        id: "cs_test_1",
        object: "checkout.session",
        mode: overrides.mode ?? "subscription",
        payment_status: overrides.payment_status ?? "paid",
        customer: "cus_test_1",
        subscription: "sub_test_1",
        client_reference_id: TEST_TENANT,
      },
    },
  });
}

export function subscriptionEvent(
  type: string,
  status: string,
  overrides: { id?: string; metadata?: Record<string, string> } = {},
): string {
  return JSON.stringify({
    id: overrides.id ?? `evt_${status}_1`,
    object: "event",
    type,
    created: 1_796_000_100,
    data: {
      object: {
        id: "sub_test_1",
        object: "subscription",
        customer: { id: "cus_test_1", object: "customer" },
        status,
        cancel_at_period_end: false,
        metadata: overrides.metadata ?? { tenant_id: TEST_TENANT },
        items: { data: [{ id: "si_1", current_period_end: 1_798_000_000 }] },
      },
    },
  });
}

export function sign(payload: string, secret = TEST_WEBHOOK_SECRET): string {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret });
}
