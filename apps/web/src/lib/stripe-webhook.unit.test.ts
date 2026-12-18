import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import type { BillingStripeEvent } from "@/lib/billing-events";
import type { BookingStripeEvent } from "@/lib/booking-events";
import {
  handleStripeWebhook,
  normalizeBookingPaymentEvent,
  normalizeStripeEvent,
} from "@/lib/stripe-webhook";
import {
  TEST_BOOKING,
  TEST_TENANT,
  TEST_WEBHOOK_SECRET,
  checkoutCompleted,
  paymentCompleted,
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

function fakeSendBooking() {
  return vi.fn(async (event: BookingStripeEvent) => {
    void event;
    return undefined;
  });
}

async function postBooking(body: string, sendBooking = fakeSendBooking()) {
  const send = fakeSend();
  const result = await handleStripeWebhook({
    body,
    signature: sign(body),
    secret: TEST_WEBHOOK_SECRET,
    send,
    sendBooking,
  });
  return { result, send, sendBooking };
}

describe("handleStripeWebhook booking hand-off", () => {
  it("sends a paid booking checkout once to the booking job", async () => {
    const { result, send, sendBooking } = await postBooking(paymentCompleted());
    expect(result).toEqual({ status: 200, body: { received: true } });
    expect(send).not.toHaveBeenCalled();
    expect(sendBooking).toHaveBeenCalledTimes(1);
    expect(sendBooking).toHaveBeenCalledWith({
      id: "stripe-booking-evt_payment_1",
      name: "booking/stripe-event.received",
      data: {
        event_id: "evt_payment_1",
        type: "checkout.session.completed",
        created: new Date(1_796_000_300 * 1000).toISOString(),
        checkout_session_id: "cs_test_booking_1",
        booking_id: TEST_BOOKING,
        payment_intent_id: "pi_test_1",
        amount_total: 40002,
        currency: "EUR",
      },
    });
  });

  it("reads an expanded payment intent's id", async () => {
    const { sendBooking } = await postBooking(
      paymentCompleted({ payment_intent: { id: "pi_expanded_1", object: "payment_intent" } }),
    );
    const data = sendBooking.mock.calls[0]?.[0].data;
    expect(data && "payment_intent_id" in data ? data.payment_intent_id : null).toBe(
      "pi_expanded_1",
    );
  });

  it("never sends a subscription checkout to the booking job", async () => {
    const { send, sendBooking } = await postBooking(checkoutCompleted());
    expect(send).toHaveBeenCalledTimes(1);
    expect(sendBooking).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing booking_id", { booking_id: null }],
    ["a booking_id that is not a uuid", { booking_id: "not-a-uuid" }],
    ["a missing payment intent", { payment_intent: null }],
    ["a missing amount", { amount_total: null }],
    ["a missing currency", { currency: null }],
  ])("ignores a paid session with %s", async (_label, overrides) => {
    const { result, send, sendBooking } = await postBooking(paymentCompleted(overrides));
    expect(result).toEqual({ status: 200, body: { received: true, message: "ignored" } });
    expect(send).not.toHaveBeenCalled();
    expect(sendBooking).not.toHaveBeenCalled();
  });

  it("ignores and logs an unpaid booking checkout, without the URL or payload", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { result, sendBooking } = await postBooking(
      paymentCompleted({ payment_status: "unpaid" }),
    );
    expect(result).toEqual({ status: 200, body: { received: true, message: "ignored" } });
    expect(sendBooking).not.toHaveBeenCalled();
    expect(warnings).toHaveBeenCalledWith(
      "[stripe-webhook] booking checkout completed but not paid",
      { event_id: "evt_payment_1", checkout_session_id: "cs_test_booking_1" },
    );
    expect(JSON.stringify(warnings.mock.calls)).not.toContain("checkout.stripe.com");
    warnings.mockRestore();
  });

  it("sends an expired booking checkout to the booking job, without amount or intent", async () => {
    const { result, send, sendBooking } = await postBooking(
      paymentCompleted({
        id: "evt_expired_1",
        type: "checkout.session.expired",
        payment_status: "unpaid",
        payment_intent: null,
        amount_total: null,
      }),
    );
    expect(result).toEqual({ status: 200, body: { received: true } });
    expect(send).not.toHaveBeenCalled();
    expect(sendBooking).toHaveBeenCalledTimes(1);
    expect(sendBooking).toHaveBeenCalledWith({
      id: "stripe-booking-evt_expired_1",
      name: "booking/stripe-event.received",
      data: {
        event_id: "evt_expired_1",
        type: "checkout.session.expired",
        created: new Date(1_796_000_300 * 1000).toISOString(),
        checkout_session_id: "cs_test_booking_1",
        booking_id: TEST_BOOKING,
      },
    });
  });

  it.each([
    ["in subscription mode", { mode: "subscription" }],
    ["without a booking_id", { booking_id: null }],
    ["with a booking_id that is not a uuid", { booking_id: "not-a-uuid" }],
  ])("ignores an expired session %s", async (_label, overrides) => {
    const { result, sendBooking } = await postBooking(
      paymentCompleted({
        type: "checkout.session.expired",
        payment_status: "unpaid",
        ...overrides,
      }),
    );
    expect(result).toEqual({ status: 200, body: { received: true, message: "ignored" } });
    expect(sendBooking).not.toHaveBeenCalled();
  });

  it("answers 500 when the expired booking send fails, so Stripe retries", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sendBooking = vi.fn(async () => {
      throw new Error("inngest down");
    });
    const { result } = await postBooking(
      paymentCompleted({ type: "checkout.session.expired", payment_status: "unpaid" }),
      sendBooking,
    );
    expect(result).toEqual({ status: 500, body: { received: false, message: "retry" } });
    errors.mockRestore();
  });

  it("answers 500 when the booking send fails, so Stripe retries", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sendBooking = vi.fn(async () => {
      throw new Error("inngest down");
    });
    const { result } = await postBooking(paymentCompleted(), sendBooking);
    expect(result).toEqual({ status: 500, body: { received: false, message: "retry" } });
    expect(errors).toHaveBeenCalledWith(
      "[stripe-webhook] could not hand the event to the booking job",
      { event_id: "evt_payment_1", error: "Error" },
    );
    errors.mockRestore();
  });

  it("gives a redelivered booking event the same Inngest id", async () => {
    const sendBooking = fakeSendBooking();
    await postBooking(paymentCompleted(), sendBooking);
    await postBooking(paymentCompleted(), sendBooking);
    expect(sendBooking.mock.calls.map(([event]) => event.id)).toEqual([
      "stripe-booking-evt_payment_1",
      "stripe-booking-evt_payment_1",
    ]);
  });
});

describe("normalizeBookingPaymentEvent", () => {
  const parse = (body: string) => JSON.parse(body) as Stripe.Event;

  it("uppercases the currency", () => {
    const result = normalizeBookingPaymentEvent(parse(paymentCompleted({ currency: "usd" })));
    const data = result && "data" in result ? result.data : null;
    expect(data && "currency" in data ? data.currency : null).toBe("USD");
  });

  it("returns null for a subscription checkout", () => {
    expect(normalizeBookingPaymentEvent(parse(checkoutCompleted()))).toBeNull();
  });

  it("leaves the subscription normalizer returning null for a booking checkout", () => {
    expect(normalizeStripeEvent(parse(paymentCompleted()))).toBeNull();
  });
});
