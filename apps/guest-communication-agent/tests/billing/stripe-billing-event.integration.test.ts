import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyBillingEvent,
  applyStripeEventRpc,
  type StripeEventOutcome,
} from "@/billing/stripe-billing-event";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
} from "../tenant-agent/fixture-tenant";
import { localAgentStack } from "../tenant-agent/local-stack";

// The Stripe webhook acceptance scenarios from the billing job down to the database (issue #60):
// checkout sets pro, a redelivery changes nothing, an older update after a newer deletion keeps
// free, an unknown customer changes nothing, and the month's quota keeps used across plan changes.
// The test owns its tenant and its Stripe ids (random per run) and deletes its stripe_event rows.
// Skips like reservation-sweeper.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[stripe-billing-event.integration] skipped: ${skipReason}`);
}

describe.skipIf(skipReason !== null)("stripe billing event against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const serviceReady = service as Extract<typeof service, { ready: true }>;
  const run = randomUUID().slice(0, 8);
  const customerId = `cus_it_${run}`;
  const subscriptionId = `sub_it_${run}`;
  const eventIds: string[] = [];
  let admin: SupabaseClient;
  let fixture: FixtureTenant;

  beforeAll(async () => {
    admin = createClient(serviceReady.url, serviceReady.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    fixture = await createFixtureTenant(admin, ready);
    const { error } = await admin
      .from("tenant")
      .update({ plan: "free" })
      .eq("id", fixture.tenantId);
    if (error) {
      throw new Error(`setting the fixture to free failed: ${error.message}`);
    }
  });

  afterAll(async () => {
    if (eventIds.length > 0) {
      await admin.from("stripe_event").delete().in("event_id", eventIds);
      const { count } = await admin
        .from("stripe_event")
        .select("event_id", { count: "exact", head: true })
        .in("event_id", eventIds);
      expect(count).toBe(0);
    }
    if (!fixture) {
      return;
    }
    const leftovers = await deleteFixture(admin, {
      tenantIds: [fixture.tenantId],
      userIds: [fixture.host.userId],
    });
    expect(leftovers).toEqual({
      unanswered_question: 0,
      conversation: 0,
      message: 0,
      kb_document: 0,
      guest: 0,
      tenant_quota: 0,
      usage_event: 0,
      llm_call: 0,
    });
  });

  function deliver(
    name: string,
    type: string,
    createdSecond: number,
    fields: {
      status: string | null;
      subscription?: string | null;
      customer?: string;
      hint?: boolean;
    },
  ): Promise<StripeEventOutcome> {
    const eventId = `evt_it_${run}_${name}`;
    if (!eventIds.includes(eventId)) {
      eventIds.push(eventId);
    }
    return applyBillingEvent({
      data: {
        event_id: eventId,
        type,
        created: new Date(Date.UTC(2026, 11, 1, 10, 0, createdSecond)).toISOString(),
        customer_id: fields.customer ?? customerId,
        subscription_id: fields.subscription === undefined ? subscriptionId : fields.subscription,
        status: fields.status,
        current_period_end: null,
        cancel_at_period_end: false,
        tenant_hint: fields.hint ? fixture.tenantId : null,
        object_id: subscriptionId,
      },
      apply: (args) => applyStripeEventRpc(admin, args),
      log: () => undefined,
    });
  }

  async function plan(): Promise<string> {
    const { data, error } = await admin
      .from("tenant")
      .select("plan")
      .eq("id", fixture.tenantId)
      .single();
    if (error) {
      throw new Error(error.message);
    }
    return data.plan as string;
  }

  async function quota(): Promise<{ used: number; included: number }> {
    const { data, error } = await admin
      .from("tenant_quota")
      .select("used, included")
      .eq("tenant_id", fixture.tenantId)
      .single();
    if (error) {
      throw new Error(error.message);
    }
    return data as { used: number; included: number };
  }

  it("applies checkout once, keeps order and keeps the month's used", async () => {
    const now = new Date();
    const periodStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const inserted = await admin.from("tenant_quota").insert({
      tenant_id: fixture.tenantId,
      period_start: periodStart,
      included: 0,
      overage_percent: 10,
      used: 3,
    });
    expect(inserted.error).toBeNull();

    await expect(
      deliver("checkout", "checkout.session.completed", 0, { status: "active", hint: true }),
    ).resolves.toBe("applied");
    expect(await plan()).toBe("pro");
    expect(await quota()).toEqual({ used: 3, included: 500 });

    // A redelivery after a manual change applies nothing.
    await admin.from("tenant").update({ plan: "free" }).eq("id", fixture.tenantId);
    await expect(
      deliver("checkout", "checkout.session.completed", 0, { status: "active", hint: true }),
    ).resolves.toBe("duplicate");
    expect(await plan()).toBe("free");
    await admin.from("tenant").update({ plan: "pro" }).eq("id", fixture.tenantId);

    await expect(
      deliver("deleted", "customer.subscription.deleted", 10, { status: "canceled" }),
    ).resolves.toBe("applied");
    expect(await plan()).toBe("free");
    expect(await quota()).toEqual({ used: 3, included: 0 });

    await expect(
      deliver("older-updated", "customer.subscription.updated", 5, { status: "active" }),
    ).resolves.toBe("stale");
    expect(await plan()).toBe("free");
  });

  it("changes nothing for an unknown customer", async () => {
    const before = await plan();
    await expect(
      deliver("unknown", "customer.subscription.updated", 20, {
        status: "active",
        customer: `cus_unknown_${run}`,
        subscription: `sub_unknown_${run}`,
      }),
    ).resolves.toBe("unknown_customer");
    expect(await plan()).toBe(before);
    const { data } = await admin
      .from("tenant_subscription")
      .select("tenant_id")
      .eq("stripe_subscription_id", `sub_unknown_${run}`);
    expect(data).toEqual([]);
  });
});
