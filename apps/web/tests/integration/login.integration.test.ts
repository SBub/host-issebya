import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { anonClient, localSupabase, loginWithOtp } from "./local-supabase";

const env = await localSupabase();
if (!env) {
  console.warn(
    "Skipping login integration test: local Supabase is not running (yarn supabase start), or NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are not set (apps/web/.env.development, or export API_URL and ANON_KEY from yarn supabase status -o env)",
  );
}

function freshEmail(role: string): string {
  return `${role}-${randomUUID()}@test.local`;
}

describe.skipIf(!env)("email OTP login against local Supabase", () => {
  it("isolates tenants and guests through the real API and session", async () => {
    if (!env) return;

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

    // Guest 1: public read, one guest and one conversation however often it is asked.
    const guest1 = await loginWithOtp(env, freshEmail("guest-1"));
    const publicUnit = await guest1.rpc("get_public_unit", { unit_id: unitId });
    expect(publicUnit.error).toBeNull();
    expect(publicUnit.data).toEqual([
      {
        id: unitId,
        name: "Integration Room",
        property_id: property.data?.id,
        property_name: "Integration Property",
      },
    ]);

    const firstGuest = await guest1.rpc("ensure_guest", { name: null });
    const secondGuest = await guest1.rpc("ensure_guest", { name: null });
    expect(firstGuest.error).toBeNull();
    expect(secondGuest.data?.id).toBe(firstGuest.data?.id);

    const firstConversation = await guest1.rpc("ensure_conversation", {
      property_unit_id: unitId,
    });
    const secondConversation = await guest1.rpc("ensure_conversation", {
      property_unit_id: unitId,
    });
    expect(firstConversation.error).toBeNull();
    expect(secondConversation.data?.id).toBe(firstConversation.data?.id);
    expect(firstConversation.data?.tenant_id).toBe(tenantA.data);

    // Guest 2 opens their own conversation; guest 1 never sees it.
    const guest2 = await loginWithOtp(env, freshEmail("guest-2"));
    expect((await guest2.rpc("ensure_guest", { name: null })).error).toBeNull();
    const otherConversation = await guest2.rpc("ensure_conversation", {
      property_unit_id: unitId,
    });
    expect(otherConversation.error).toBeNull();
    expect(otherConversation.data?.id).not.toBe(firstConversation.data?.id);

    const seenByGuest1 = await guest1.from("conversation").select("id");
    expect(seenByGuest1.data?.map((row) => row.id)).toEqual([firstConversation.data?.id]);

    // Anon cannot create a guest.
    const anonGuest = await anonClient(env).rpc("ensure_guest", { name: null });
    expect(anonGuest.error).not.toBeNull();
  });
});
