import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createFixtureTenant,
  deleteFixture,
  localServiceClient,
  signedInClient,
  type FixtureTenant,
} from "./fixture-tenant";
import { localSupabase, skipOrFail } from "./local-supabase";

// Stripe Billing data as real signed-in owners see it through supabase-js (issue #60): a member
// reads only their own tenant's subscription, and no owner writes tenant_subscription,
// stripe_event, tenant.plan or tenant.stripe_customer_id. The service client only sets up the
// fixtures (two tenants, A's subscription row) and deletes them.

const env = await localSupabase();
if (!env) {
  skipOrFail(
    "Skipping billing integration test: local Supabase is not running (yarn supabase start)",
  );
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping billing integration test: no local service role key in yarn supabase status -o env",
  );
}

describe.skipIf(!env || !service)("billing data against local Supabase", () => {
  let tenantA: FixtureTenant;
  let tenantB: FixtureTenant;
  const createdUsers: string[] = [];
  const createdTenants: string[] = [];
  const subscriptionId = `sub_it_${randomUUID()}`;

  beforeAll(async () => {
    if (!env || !service) return;
    tenantA = await createFixtureTenant(service, env);
    createdTenants.push(tenantA.tenantId);
    createdUsers.push(tenantA.host.userId);
    tenantB = await createFixtureTenant(service, env);
    createdTenants.push(tenantB.tenantId);
    createdUsers.push(tenantB.host.userId);

    const { error } = await service.from("tenant_subscription").insert({
      tenant_id: tenantA.tenantId,
      stripe_subscription_id: subscriptionId,
      status: "active",
      stripe_event_created: new Date().toISOString(),
    });
    if (error) {
      throw new Error(`creating A's subscription failed: ${error.message}`);
    }
  });

  afterAll(async () => {
    if (!service) return;
    const leftovers = await deleteFixture(service, {
      tenantIds: createdTenants,
      userIds: createdUsers,
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
    const { count } = await service
      .from("tenant_subscription")
      .select("tenant_id", { count: "exact", head: true })
      .in("tenant_id", createdTenants);
    expect(count).toBe(0);
  });

  it("lets a member read only their own tenant's subscription", async () => {
    if (!env) return;
    const ownerA = await signedInClient(env, tenantA.host);
    const ownerB = await signedInClient(env, tenantB.host);

    const seenByA = await ownerA.from("tenant_subscription").select("tenant_id, status");
    expect(seenByA.error).toBeNull();
    expect(seenByA.data).toEqual([{ tenant_id: tenantA.tenantId, status: "active" }]);

    const seenByB = await ownerB
      .from("tenant_subscription")
      .select("tenant_id")
      .eq("tenant_id", tenantA.tenantId);
    expect(seenByB.error).toBeNull();
    expect(seenByB.data).toEqual([]);
  });

  it("refuses every billing write by an owner", async () => {
    if (!env) return;
    const ownerA = await signedInClient(env, tenantA.host);

    const insert = await ownerA.from("tenant_subscription").insert({
      tenant_id: tenantA.tenantId,
      stripe_subscription_id: `sub_forged_${randomUUID()}`,
      status: "active",
      stripe_event_created: new Date().toISOString(),
    });
    expect(insert.error?.code).toBe("42501");

    const update = await ownerA
      .from("tenant_subscription")
      .update({ status: "canceled" })
      .eq("tenant_id", tenantA.tenantId);
    expect(update.error?.code).toBe("42501");

    const events = await ownerA.from("stripe_event").select("event_id");
    expect(events.error?.code).toBe("42501");

    const plan = await ownerA.from("tenant").update({ plan: "free" }).eq("id", tenantA.tenantId);
    expect(plan.error?.code).toBe("42501");

    const customer = await ownerA
      .from("tenant")
      .update({ stripe_customer_id: "cus_forged" })
      .eq("id", tenantA.tenantId);
    expect(customer.error?.code).toBe("42501");

    const { data } = await ownerA
      .from("tenant")
      .select("plan, stripe_customer_id")
      .eq("id", tenantA.tenantId)
      .single();
    expect(data).toEqual({ plan: "pro", stripe_customer_id: null });
  });
});
