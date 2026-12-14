import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadMemberTenants } from "@/lib/profiles";
import { hostHomePath, loginRedirectFor } from "@/lib/routes";
import { DEMO_SEED } from "./demo-seed";
import { anonClient, localSupabase, loginWithOtp, type LocalSupabase } from "./local-supabase";

const env = await localSupabase();
if (!env) {
  console.warn(
    "Skipping web integration test: local Supabase is not running (yarn supabase start)",
  );
}

function freshEmail(role: string): string {
  return `${role}-${randomUUID()}@test.local`;
}

// The seeded chat unit, or a clear error when the seed is not loaded.
async function requireDemoSeed(stack: LocalSupabase): Promise<void> {
  const seeded = await anonClient(stack).rpc("get_public_unit", {
    unit_id: DEMO_SEED.chatUnitId,
  });
  if (seeded.error || !Array.isArray(seeded.data) || seeded.data.length === 0) {
    throw new Error(
      "The demo seed is missing: run yarn supabase db reset to load supabase/seed.sql",
    );
  }
}

describe.skipIf(!env)("email OTP login against local Supabase", () => {
  it("isolates tenants and guests through the real API and session", async () => {
    if (!env) return;
    await requireDemoSeed(env);

    // Hosts: each creates a tenant and sees only their own.
    const hostA = await loginWithOtp(env, freshEmail("host-a"));
    const hostB = await loginWithOtp(env, freshEmail("host-b"));
    const tenantA = await hostA.rpc("create_tenant", { name: "Integration A" });
    const tenantB = await hostB.rpc("create_tenant", { name: "Integration B" });
    expect(tenantA.error).toBeNull();
    expect(tenantB.error).toBeNull();

    const seenByA = await hostA.from("tenant").select("id");
    expect(seenByA.error).toBeNull();
    expect(seenByA.data?.map((row) => row.id)).toEqual([tenantA.data]);

    // Host A creates a property and a unit with their own session.
    const property = await hostA
      .from("property")
      .insert({ tenant_id: tenantA.data, name: "Integration Property", timezone: "Europe/Lisbon" })
      .select("id")
      .single();
    expect(property.error).toBeNull();
    const unit = await hostA
      .from("property_unit")
      .insert({
        tenant_id: tenantA.data,
        property_id: property.data?.id,
        type: "room",
        name: "Integration Room",
        max_guests: 2,
        nightly_price_cents: 5000,
        currency: "EUR",
      })
      .select("id")
      .single();
    expect(unit.error).toBeNull();
    const unitId = unit.data?.id as string;

    // Guest 1: public read of host A's unit, chat not available on a free plan.
    const guest1 = await loginWithOtp(env, freshEmail("guest-1"));
    const publicUnit = await guest1.rpc("get_public_unit", { unit_id: unitId });
    expect(publicUnit.error).toBeNull();
    expect(publicUnit.data).toEqual([
      {
        id: unitId,
        name: "Integration Room",
        property_id: property.data?.id,
        property_name: "Integration Property",
        chat_available: false,
      },
    ]);

    // Host A turns chat on: still unavailable on the free plan, and the guest is refused.
    const toggled = await hostA
      .from("property_unit")
      .update({ chat_enabled: true })
      .eq("id", unitId)
      .select("chat_enabled")
      .single();
    expect(toggled.error).toBeNull();
    expect(toggled.data?.chat_enabled).toBe(true);
    const stillFree = await guest1.rpc("get_public_unit", { unit_id: unitId });
    expect(stillFree.data?.[0]?.chat_available).toBe(false);

    const firstGuest = await guest1.rpc("ensure_guest", { name: null });
    const secondGuest = await guest1.rpc("ensure_guest", { name: null });
    expect(firstGuest.error).toBeNull();
    expect(secondGuest.data?.id).toBe(firstGuest.data?.id);

    const refused = await guest1.rpc("ensure_conversation", { property_unit_id: unitId });
    expect(refused.error?.code).toBe("42501");

    // Guests chat on the seeded unit (demo tenant on pro, chat on): one conversation each.
    const firstConversation = await guest1.rpc("ensure_conversation", {
      property_unit_id: DEMO_SEED.chatUnitId,
    });
    const secondConversation = await guest1.rpc("ensure_conversation", {
      property_unit_id: DEMO_SEED.chatUnitId,
    });
    expect(firstConversation.error).toBeNull();
    expect(secondConversation.data?.id).toBe(firstConversation.data?.id);
    expect(firstConversation.data?.tenant_id).toBe(DEMO_SEED.tenantId);

    // Guest 2 opens their own conversation; guest 1 never sees it.
    const guest2 = await loginWithOtp(env, freshEmail("guest-2"));
    expect((await guest2.rpc("ensure_guest", { name: null })).error).toBeNull();
    const otherConversation = await guest2.rpc("ensure_conversation", {
      property_unit_id: DEMO_SEED.chatUnitId,
    });
    expect(otherConversation.error).toBeNull();
    expect(otherConversation.data?.id).not.toBe(firstConversation.data?.id);

    const seenByGuest1 = await guest1.from("conversation").select("id");
    expect(seenByGuest1.data?.map((row) => row.id)).toEqual([firstConversation.data?.id]);

    // The seeded unit without chat refuses too.
    const noChat = await guest1.rpc("ensure_conversation", {
      property_unit_id: DEMO_SEED.noChatUnitId,
    });
    expect(noChat.error?.code).toBe("42501");

    // Anon cannot create a guest.
    const anonGuest = await anonClient(env).rpc("ensure_guest", { name: null });
    expect(anonGuest.error).not.toBeNull();
  });

  it("routes a new login to List your property, then to the dashboard", async () => {
    if (!env) return;

    const host = await loginWithOtp(env, freshEmail("new-host"));
    const before = await loadMemberTenants(host);
    expect(before).toEqual([]);
    expect(hostHomePath(before.length)).toBe("/host/start");

    const created = await host.rpc("create_tenant", { name: "Listed Business" });
    expect(created.error).toBeNull();

    const after = await loadMemberTenants(host);
    expect(after).toEqual([{ id: created.data, name: "Listed Business", plan: "free" }]);
    expect(hostHomePath(after.length)).toBe("/dashboard");

    const second = await host.rpc("create_tenant", { name: "Second Business" });
    expect(second.error?.code).toBe("23505");
    expect(await loadMemberTenants(host)).toHaveLength(1);
  });

  it("lets the seeded demo host log in and see the demo tenant", async () => {
    if (!env) return;
    await requireDemoSeed(env);

    const demoHost = await loginWithOtp(env, DEMO_SEED.hostEmail);
    const user = await demoHost.auth.getUser();
    expect(user.data.user?.id).toBe(DEMO_SEED.hostUserId);

    const tenants = await loadMemberTenants(demoHost);
    expect(tenants).toEqual([{ id: DEMO_SEED.tenantId, name: "Demo Host", plan: "pro" }]);
  });

  it("logs out and sends the dashboard back to login", async () => {
    if (!env) return;

    const client = await loginWithOtp(env, freshEmail("logout"));
    expect((await client.auth.getUser()).data.user).not.toBeNull();

    expect((await client.auth.signOut()).error).toBeNull();
    const after = await client.auth.getUser();
    expect(after.data.user).toBeNull();
    expect(loginRedirectFor("/dashboard", "", Boolean(after.data.user))).toBe(
      `/login?next=${encodeURIComponent("/dashboard")}`,
    );
  });
});
