import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { todayIn } from "@/lib/busy-calendar";
import { MAX_PRICE_CENTS } from "@/lib/form-values";
import { payoutPreview } from "@/lib/platform-fee";
import { loadPlatformFeeBps } from "@/lib/platform-fee-loader";
import {
  createFixtureTenant,
  deleteFixture,
  localServiceClient,
  setBookingsEnabled,
  signedInClient,
  type FixtureTenant,
} from "./fixture-tenant";
import { anonClient, localSupabase, skipOrFail } from "./local-supabase";

// The payout preview against the database (issue #263): the fee create_booking_hold really stores
// equals payoutPreview at the rate the host's session reads. The service client only makes the
// fixture tenant ready for bookings, turns the database switch on (restored in afterAll), creates
// the guest user and deletes everything in afterAll.

const env = await localSupabase();
if (!env) {
  skipOrFail(
    "Skipping platform fee integration test: local Supabase is not running (yarn supabase start)",
  );
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping platform fee integration test: no local service role key in yarn supabase status -o env",
  );
}

function day(offset: number): string {
  const date = new Date(`${todayIn("Europe/Lisbon", new Date())}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

describe.skipIf(!env || !service)("platform fee against local Supabase", () => {
  let tenant: FixtureTenant;
  let host: SupabaseClient;
  let guest: SupabaseClient;
  const createdUsers: string[] = [];
  const createdTenants: string[] = [];
  let savedBookingsEnabled: boolean | null = null;

  beforeAll(async () => {
    if (!env || !service) return;
    savedBookingsEnabled = await setBookingsEnabled(service, true);
    tenant = await createFixtureTenant(service, env);
    createdTenants.push(tenant.tenantId);
    createdUsers.push(tenant.host.userId);
    const ready = await service
      .from("tenant")
      .update({
        stripe_account_id: `acct_it_${randomUUID().slice(0, 8)}`,
        stripe_account_transfers_active: true,
        stripe_account_payouts_enabled: true,
      })
      .eq("id", tenant.tenantId);
    if (ready.error) {
      throw new Error(`making the tenant ready failed: ${ready.error.message}`);
    }
    host = await signedInClient(env, tenant.host);

    const email = `fee-guest-${randomUUID()}@test.local`;
    const password = randomUUID();
    const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) {
      throw new Error(`creating the guest failed: ${created.error?.message}`);
    }
    createdUsers.push(created.data.user.id);
    guest = await signedInClient(env, { email, password, userId: created.data.user.id });
    expect((await guest.rpc("ensure_guest", { name: null })).error).toBeNull();
  });

  afterAll(async () => {
    if (!service) return;
    if (savedBookingsEnabled !== null) {
      await setBookingsEnabled(service, savedBookingsEnabled);
    }
    const leftovers = await deleteFixture(service, {
      tenantIds: createdTenants,
      userIds: createdUsers,
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
  });

  it("lets the host read the rate and refuses anon", async () => {
    if (!env) return;
    expect(await loadPlatformFeeBps(host)).toBe(1000);
    const refused = await anonClient(env).rpc("platform_fee_bps");
    expect(refused.error?.code).toBe("42501");
  });

  it.each([1, 9, 10, 1085, 3255, 11111, 99999, MAX_PRICE_CENTS])(
    "stores the fee the preview shows for a total of %i cents",
    async (total) => {
      const priced = await host
        .from("property_unit")
        .update({ nightly_price_cents: total })
        .eq("id", tenant.unitId)
        .select("nightly_price_cents");
      expect(priced.error).toBeNull();
      expect(priced.data).toEqual([{ nightly_price_cents: total }]);

      const requestId = randomUUID();
      const held = await guest.rpc("create_booking_hold", {
        unit_id: tenant.unitId,
        check_in: day(10),
        check_out: day(11),
        guests: 2,
        client_request_id: requestId,
      });
      expect(held.error).toBeNull();

      const stored = await host
        .from("booking")
        .select("id, total_cents, platform_fee_cents")
        .eq("client_request_id", requestId)
        .single();
      expect(stored.error).toBeNull();
      expect(stored.data).toMatchObject({
        total_cents: total,
        platform_fee_cents: payoutPreview(total, await loadPlatformFeeBps(host)).feeCents,
      });

      // A guest may have only two live holds, and the next total uses the same night.
      const released = await guest.rpc("release_booking_hold", { booking_id: stored.data?.id });
      expect(released.error).toBeNull();
      expect(released.data).toBe(true);
    },
  );
});
