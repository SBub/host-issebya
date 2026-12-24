import { NonRetriableError } from "inngest";
import { describe, expect, it, vi } from "vitest";
import { billingStripeEventDataSchema } from "@/billing/events";
import {
  applyBillingEvent,
  STRIPE_BILLING_CONCURRENCY,
  type ApplyStripeEventArgs,
  type StripeEventOutcome,
} from "@/billing/stripe-billing-event";

vi.mock("@/lib/supabase.js", () => ({ createAdminClient: vi.fn() }));

const TENANT = "00000000-0000-0000-0000-00000000000a";

function eventData(overrides: Record<string, unknown> = {}) {
  return {
    event_id: "evt_1",
    type: "customer.subscription.updated",
    created: "2026-12-01T10:00:00.000Z",
    customer_id: "cus_1",
    subscription_id: "sub_1",
    status: "active",
    current_period_end: "2027-01-01T10:00:00.000Z",
    cancel_at_period_end: true,
    tenant_hint: TENANT,
    object_id: "sub_1",
    ...overrides,
  };
}

function fakeApply(outcome: StripeEventOutcome) {
  return vi.fn(async (args: ApplyStripeEventArgs) => {
    void args;
    return outcome;
  });
}

describe("applyBillingEvent", () => {
  it("maps the event to apply_stripe_event's parameters", async () => {
    const apply = fakeApply("applied");
    await expect(applyBillingEvent({ data: eventData(), apply })).resolves.toBe("applied");
    expect(apply).toHaveBeenCalledWith({
      event_id: "evt_1",
      event_type: "customer.subscription.updated",
      event_created: "2026-12-01T10:00:00.000Z",
      customer_id: "cus_1",
      subscription_id: "sub_1",
      subscription_status: "active",
      current_period_end: "2027-01-01T10:00:00.000Z",
      cancel_at_period_end: true,
      tenant_hint: TENANT,
    });
  });

  it("rejects malformed data without reaching the database", async () => {
    for (const data of [
      eventData({ event_id: "not-an-event" }),
      eventData({ type: "invoice.paid" }),
      eventData({ status: "something_new" }),
      eventData({ tenant_hint: "not-a-uuid" }),
      eventData({ created: "yesterday" }),
      null,
    ]) {
      const apply = fakeApply("applied");
      await expect(applyBillingEvent({ data, apply })).rejects.toBeInstanceOf(NonRetriableError);
      expect(apply).not.toHaveBeenCalled();
    }
  });

  it("logs an unknown customer with ids only and returns it without throwing", async () => {
    const log = vi.fn();
    await expect(
      applyBillingEvent({ data: eventData(), apply: fakeApply("unknown_customer"), log }),
    ).resolves.toBe("unknown_customer");
    expect(log).toHaveBeenCalledWith("[billing] stripe event unknown_customer", {
      event_id: "evt_1",
      type: "customer.subscription.updated",
      customer_id: "cus_1",
    });
  });

  it("does not log an applied or duplicate event", async () => {
    const log = vi.fn();
    await applyBillingEvent({ data: eventData(), apply: fakeApply("applied"), log });
    await applyBillingEvent({ data: eventData(), apply: fakeApply("duplicate"), log });
    expect(log).not.toHaveBeenCalled();
  });

  it("rethrows a database error so Inngest retries", async () => {
    const apply = vi.fn(async () => {
      throw new Error("apply_stripe_event failed: boom");
    });
    await expect(applyBillingEvent({ data: eventData(), apply })).rejects.toThrow("boom");
  });

  it("runs one event per Stripe customer at a time", () => {
    expect(STRIPE_BILLING_CONCURRENCY).toEqual({ limit: 1, key: "event.data.customer_id" });
    expect(Object.keys(billingStripeEventDataSchema.shape)).toContain(
      STRIPE_BILLING_CONCURRENCY.key.replace("event.data.", ""),
    );
  });
});
