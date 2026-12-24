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

export const TEST_BOOKING = "00000000-0000-0000-000b-0000000000b1";

// A booking's Checkout session (mode payment). null removes a field.
export function paymentCompleted(
  overrides: {
    id?: string;
    type?: string;
    mode?: string;
    payment_status?: string;
    booking_id?: string | null;
    payment_intent?: string | { id: string; object: string } | null;
    amount_total?: number | null;
    currency?: string | null;
  } = {},
): string {
  const pick = <T>(value: T | undefined, fallback: T): T =>
    value === undefined ? fallback : value;
  const bookingId = pick(overrides.booking_id, TEST_BOOKING);
  return JSON.stringify({
    id: overrides.id ?? "evt_payment_1",
    object: "event",
    type: overrides.type ?? "checkout.session.completed",
    created: 1_796_000_300,
    data: {
      object: {
        id: "cs_test_booking_1",
        object: "checkout.session",
        mode: overrides.mode ?? "payment",
        payment_status: overrides.payment_status ?? "paid",
        payment_intent: pick(overrides.payment_intent, "pi_test_1"),
        amount_total: pick(overrides.amount_total, 40002),
        currency: pick(overrides.currency, "eur"),
        client_reference_id: bookingId,
        url: "https://checkout.stripe.com/c/pay/cs_test_booking_1#secret",
        metadata: bookingId === null ? {} : { booking_id: bookingId },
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

export function accountUpdated(
  overrides: {
    id?: string;
    type?: string;
    metadata?: Record<string, string>;
    transfers?: string;
    payouts_enabled?: boolean;
    details_submitted?: boolean;
    disabled_reason?: string | null;
  } = {},
): string {
  return JSON.stringify({
    id: overrides.id ?? "evt_account_1",
    object: "event",
    type: overrides.type ?? "account.updated",
    created: 1_796_000_200,
    account: "acct_test_1",
    data: {
      object: {
        id: "acct_test_1",
        object: "account",
        capabilities: { transfers: overrides.transfers ?? "active" },
        payouts_enabled: overrides.payouts_enabled ?? true,
        details_submitted: overrides.details_submitted ?? true,
        requirements: {
          disabled_reason:
            overrides.disabled_reason === undefined ? null : overrides.disabled_reason,
        },
        metadata: overrides.metadata ?? { tenant_id: TEST_TENANT },
      },
    },
  });
}
