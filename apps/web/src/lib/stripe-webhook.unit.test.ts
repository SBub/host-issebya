import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import type { BillingStripeEvent } from "@/lib/billing-events";
import { handleStripeWebhook, normalizeStripeEvent } from "@/lib/stripe-webhook";
import {
  TEST_TENANT,
  TEST_WEBHOOK_SECRET,
  checkoutCompleted,
  sign,
  subscriptionEvent,
} from "@/testing/stripe-events";

function fakeSend() {
  return vi.fn(async (event: BillingStripeEvent) => {
    void event;
    return undefined;
  });
}

function post(body: string, signature: string | null, send = fakeSend()) {
  return handleStripeWebhook({ body, signature, secret: TEST_WEBHOOK_SECRET, send }).then(
    (result) => ({ result, send }),
  );
}

describe("handleStripeWebhook signature", () => {
  it("refuses a payload signed with another secret", async () => {
    const body = checkoutCompleted();
    const { result, send } = await post(body, sign(body, "whsec_other"));
    expect(result.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a tampered body", async () => {
    const body = checkoutCompleted();
    const { result, send } = await post(body.replace("cus_test_1", "cus_evil"), sign(body));
    expect(result.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a missing signature", async () => {
    const { result, send } = await post(checkoutCompleted(), null);
    expect(result).toEqual({
      status: 400,
      body: { received: false, message: "invalid signature" },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("answers 500 without a webhook secret, so Stripe retries", async () => {
    const send = fakeSend();
    const body = checkoutCompleted();
    const result = await handleStripeWebhook({
      body,
      signature: sign(body),
      secret: undefined,
      send,
    });
    expect(result.status).toBe(500);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("handleStripeWebhook hand-off", () => {
  it("sends a paid checkout once with the Stripe event id", async () => {
    const body = checkoutCompleted();
    const { result, send } = await post(body, sign(body));
    expect(result).toEqual({ status: 200, body: { received: true } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      id: "stripe-evt_checkout_1",
      name: "billing/stripe-event.received",
      data: {
        event_id: "evt_checkout_1",
        type: "checkout.session.completed",
        created: new Date(1_796_000_000 * 1000).toISOString(),
        customer_id: "cus_test_1",
        subscription_id: "sub_test_1",
        status: "active",
        current_period_end: null,
        cancel_at_period_end: false,
        tenant_hint: TEST_TENANT,
        object_id: "cs_test_1",
      },
    });
  });

  it("gives a redelivered event the same Inngest id", async () => {
    const body = checkoutCompleted();
    const send = fakeSend();
    await post(body, sign(body), send);
    await post(body, sign(body), send);
    expect(send.mock.calls.map(([event]) => event.id)).toEqual([
      "stripe-evt_checkout_1",
      "stripe-evt_checkout_1",
    ]);
  });

  it("acknowledges an unhandled type without sending", async () => {
    const body = JSON.stringify({
      id: "evt_invoice_1",
      object: "event",
      type: "invoice.paid",
      created: 1_796_000_000,
      data: { object: { id: "in_1", object: "invoice" } },
    });
    const { result, send } = await post(body, sign(body));
    expect(result.status).toBe(200);
    expect(send).not.toHaveBeenCalled();
  });

  it("answers 500 when the send fails, so Stripe retries", async () => {
    const body = checkoutCompleted();
    const send = vi.fn(async () => {
      throw new Error("inngest down");
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { result } = await post(body, sign(body), send);
    expect(result.status).toBe(500);
    expect(errors).toHaveBeenCalledTimes(1);
    errors.mockRestore();
  });
});

describe("normalizeStripeEvent", () => {
  const parse = (body: string) => JSON.parse(body) as Stripe.Event;

  it("reads a deleted subscription's status and period end from the item", () => {
    const data = normalizeStripeEvent(
      parse(subscriptionEvent("customer.subscription.deleted", "canceled")),
    );
    expect(data).toMatchObject({
      type: "customer.subscription.deleted",
      customer_id: "cus_test_1",
      subscription_id: "sub_test_1",
      status: "canceled",
      current_period_end: new Date(1_798_000_000 * 1000).toISOString(),
      tenant_hint: TEST_TENANT,
    });
  });

  it("drops a tenant hint that is not a uuid", () => {
    const data = normalizeStripeEvent(
      parse(
        subscriptionEvent("customer.subscription.updated", "active", {
          metadata: { tenant_id: "not-a-uuid" },
        }),
      ),
    );
    expect(data?.tenant_hint).toBeNull();
  });

  it("sends an unpaid checkout without a subscription, so only the customer is linked", () => {
    const data = normalizeStripeEvent(parse(checkoutCompleted({ payment_status: "unpaid" })));
    expect(data).toMatchObject({ subscription_id: null, status: null, customer_id: "cus_test_1" });
  });

  it("ignores a checkout that is not a subscription", () => {
    expect(normalizeStripeEvent(parse(checkoutCompleted({ mode: "payment" })))).toBeNull();
  });
});
