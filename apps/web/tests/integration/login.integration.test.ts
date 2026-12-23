import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isOwnUnit, loadMemberTenants } from "@/lib/profiles";
import { hostHomePath, loginRedirectFor } from "@/lib/routes";
import { OWN_PROPERTY_TEXT, stayChatView } from "@/lib/stay-view";
import {
  cleanupFixture,
  createFixtureTenant,
  localServiceClient,
  signedInClient,
  type FixtureTenant,
} from "./fixture-tenant";
import {
  anonClient,
  localSupabase,
  loginWithOtp,
  type LocalSupabase,
  skipOrFail,
} from "./local-supabase";

const env = await localSupabase();
if (!env) {
  skipOrFail("Skipping web integration test: local Supabase is not running (yarn supabase start)");
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping web integration test: no local service role key in yarn supabase status -o env",
  );
}

function freshEmail(role: string): string {
  return `${role}-${randomUUID()}@test.local`;
}

describe.skipIf(!env || !service)("email OTP login against local Supabase", () => {
  // The host login and the guest chats run on a fresh pro fixture tenant. No seeded row is read: a
  // person can change the demo data by using the app locally. Every user and tenant this file
  // creates is deleted in afterAll (guests, conversations and messages cascade).
  let fixture: FixtureTenant;
  const createdUsers: string[] = [];
  const createdEmails: string[] = [];
  const createdTenants: string[] = [];

  beforeAll(async () => {
    if (!env || !service) return;
    fixture = await createFixtureTenant(service, env);
    createdTenants.push(fixture.tenantId);
    createdUsers.push(fixture.host.userId);
  });

  afterAll(async () => {
    if (!service) return;
    const leftovers = await cleanupFixture(service, {
      tenantIds: createdTenants,
      userIds: createdUsers,
      emails: createdEmails,
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
  });

  // Logs a fresh user in. Its email is recorded for deletion first: signInWithOtp creates the
  // user, so a mail read or code check that fails still leaves it findable in afterAll.
  async function freshLogin(stack: LocalSupabase, role: string): Promise<SupabaseClient> {
    const email = freshEmail(role);
    createdEmails.push(email);
    return loginWithOtp(stack, email);
  }

  it("isolates tenants and guests through the real API and session", async () => {
    if (!env) return;

    // Hosts: each creates a tenant and sees only their own.
    const hostA = await freshLogin(env, "host-a");
    const hostB = await freshLogin(env, "host-b");
    const tenantA = await hostA.rpc("create_tenant", { name: "Integration A" });
    const tenantB = await hostB.rpc("create_tenant", { name: "Integration B" });
    if (tenantA.data) createdTenants.push(tenantA.data as string);
    if (tenantB.data) createdTenants.push(tenantB.data as string);
    expect(tenantA.error).toBeNull();
    expect(tenantB.error).toBeNull();

    const seenByA = await hostA.from("tenant").select("id");
    expect(seenByA.error).toBeNull();
    expect(seenByA.data?.map((row) => row.id)).toEqual([tenantA.data]);

    // Host A creates a property and a unit with their own session.
    const property = await hostA
      .from("property")
      .insert({
        tenant_id: tenantA.data,
        name: "Integration Property",
        timezone: "Europe/Lisbon",
      })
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
    const guest1 = await freshLogin(env, "guest-1");
    const publicUnit = await guest1.rpc("get_public_unit", { unit_id: unitId });
    expect(publicUnit.error).toBeNull();
    expect(publicUnit.data).toEqual([
      {
        id: unitId,
        name: "Integration Room",
        property_id: property.data?.id,
        property_name: "Integration Property",
        chat_available: false,
        type: "room",
        description: null,
        max_guests: 2,
        nightly_price_cents: 5000,
        currency: "EUR",
        check_in_time: null,
        check_out_time: null,
        amenities: [],
        house_rules: null,
        timezone: "Europe/Lisbon",
        has_calendar_feeds: false,
        has_seasonal_prices: false,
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

    // Guests chat on the fixture unit (pro tenant, chat on): one conversation each.
    const firstConversation = await guest1.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    const secondConversation = await guest1.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    expect(firstConversation.error).toBeNull();
    expect(secondConversation.data?.id).toBe(firstConversation.data?.id);
    expect(firstConversation.data?.tenant_id).toBe(fixture.tenantId);

    // Guest 2 opens their own conversation; guest 1 never sees it.
    const guest2 = await freshLogin(env, "guest-2");
    expect((await guest2.rpc("ensure_guest", { name: null })).error).toBeNull();
    const otherConversation = await guest2.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    expect(otherConversation.error).toBeNull();
    expect(otherConversation.data?.id).not.toBe(firstConversation.data?.id);

    const seenByGuest1 = await guest1.from("conversation").select("id");
    expect(seenByGuest1.data?.map((row) => row.id)).toEqual([firstConversation.data?.id]);

    // A host chats normally on another tenant's unit.
    expect((await hostB.rpc("ensure_guest", { name: null })).error).toBeNull();
    const hostBConversation = await hostB.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    expect(hostBConversation.error).toBeNull();
    expect(hostBConversation.data?.tenant_id).toBe(fixture.tenantId);

    // A unit with chat off refuses too. Its tenant is pro, so only the chat switch refuses.
    const fixtureHost = await signedInClient(env, fixture.host);
    const noChatUnit = await fixtureHost
      .from("property_unit")
      .insert({
        tenant_id: fixture.tenantId,
        property_id: fixture.propertyId,
        type: "room",
        name: "Fixture Room Without Chat",
        max_guests: 2,
        nightly_price_cents: 5000,
        currency: "EUR",
        chat_enabled: false,
      })
      .select("id")
      .single();
    expect(noChatUnit.error).toBeNull();
    const noChat = await guest1.rpc("ensure_conversation", {
      property_unit_id: noChatUnit.data?.id,
    });
    expect(noChat.error?.code).toBe("42501");
    expect(noChat.error?.message).toBe("chat is not available for this unit");

    // Anon cannot create a guest.
    const anonGuest = await anonClient(env).rpc("ensure_guest", { name: null });
    expect(anonGuest.error).not.toBeNull();
  });

  it("routes a new login to List your property, then to the dashboard", async () => {
    if (!env) return;

    const host = await freshLogin(env, "new-host");
    const before = await loadMemberTenants(host);
    expect(before).toEqual([]);
    expect(hostHomePath(before.length)).toBe("/host/start");

    const created = await host.rpc("create_tenant", { name: "Listed Business" });
    if (created.data) createdTenants.push(created.data as string);
    expect(created.error).toBeNull();

    const after = await loadMemberTenants(host);
    expect(after).toEqual([{ id: created.data, name: "Listed Business", plan: "free" }]);
    expect(hostHomePath(after.length)).toBe("/dashboard");

    const second = await host.rpc("create_tenant", { name: "Second Business" });
    expect(second.error?.code).toBe("23505");
    expect(await loadMemberTenants(host)).toHaveLength(1);
  });

  it("logs a host in to their own tenant and refuses them a chat on their own unit", async () => {
    if (!env) return;

    // An existing, confirmed user logs in with a code and lands on their own tenant.
    const host = await loginWithOtp(env, fixture.host.email);
    const user = await host.auth.getUser();
    expect(user.data.user?.id).toBe(fixture.host.userId);

    const tenants = await loadMemberTenants(host);
    expect(tenants).toEqual([{ id: fixture.tenantId, name: fixture.tenantName, plan: "pro" }]);
    expect(hostHomePath(tenants.length)).toBe("/dashboard");

    // The host's own unit shows "This is your property".
    const own = await isOwnUnit(host, fixture.unitId);
    expect(own).toBe(true);
    expect(stayChatView({ isOwnUnit: own, chatAvailable: true })).toBe("own");
    expect(OWN_PROPERTY_TEXT).toBe("This is your property");

    // The database refuses a host a guest conversation on their own unit.
    expect((await host.rpc("ensure_guest", { name: null })).error).toBeNull();
    const refused = await host.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    expect(refused.error?.code).toBe("42501");
    expect(refused.error?.message).toBe("a host cannot chat on their own property");

    const guest = await freshLogin(env, "guest-own-unit");
    const guestOwn = await isOwnUnit(guest, fixture.unitId);
    expect(guestOwn).toBe(false);
    expect(stayChatView({ isOwnUnit: guestOwn, chatAvailable: true })).toBe("start");
    expect((await guest.rpc("ensure_guest", { name: null })).error).toBeNull();
    const opened = await guest.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    expect(opened.error).toBeNull();
  });

  it("logs out and sends the dashboard back to login", async () => {
    if (!env) return;

    const client = await freshLogin(env, "logout");
    expect((await client.auth.getUser()).data.user).not.toBeNull();

    expect((await client.auth.signOut()).error).toBeNull();
    const after = await client.auth.getUser();
    expect(after.data.user).toBeNull();
    expect(loginRedirectFor("/dashboard", "", Boolean(after.data.user))).toBe(
      `/login?next=${encodeURIComponent("/dashboard")}`,
    );
  });
});
