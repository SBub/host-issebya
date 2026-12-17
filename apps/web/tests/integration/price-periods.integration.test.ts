import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { PropertyValue, UnitValue } from "@/lib/form-values";
import { isSeasonalCurrencyLocked } from "@/lib/db-errors";
import { createProperty, createUnit } from "@/lib/host-content";
import {
  addPricePeriod,
  loadPricePeriods,
  pricePeriodErrorText,
  updatePricePeriod,
  type PricePeriodValue,
} from "@/lib/price-periods";
import { cleanupFixture, localServiceClient, trackUser } from "./fixture-tenant";
import { localSupabase, loginWithOtp, skipOrFail } from "./local-supabase";

// Seasonal prices (issue #96) through the real API and session: the 23P01 refusal of
// price_period_no_overlap from PostgREST becomes the named overlap message, back-to-back periods
// are accepted, and two edits from the same loaded version lose no update. A unit currency change
// while the unit has a season is refused by price_period_unit_currency_fkey (issue #151). Calls the
// lib functions directly; the server actions need Next cookies.

const env = await localSupabase();
if (!env) {
  skipOrFail(
    "Skipping seasonal prices integration test: local Supabase is not running (yarn supabase start)",
  );
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping seasonal prices integration test: no local service role key in yarn supabase status -o env",
  );
}

const PROPERTY: PropertyValue = { name: "Season House", address: null, timezone: "Europe/Lisbon" };

const UNIT: UnitValue = {
  name: "Season Loft",
  type: "apartment",
  description: null,
  max_guests: 2,
  nightly_price_cents: 10000,
  currency: "EUR",
  check_in_time: null,
  check_out_time: null,
  amenities: [],
  house_rules: null,
  chat_enabled: false,
};

function period(name: string, start: string, end: string, cents = 14000): PricePeriodValue {
  return { name, start_date: start, end_date: end, nightly_price_cents: cents };
}

function createdId(result: { status: string; id?: string }): string {
  if (result.status !== "created" || !result.id) {
    throw new Error(`expected created, got ${JSON.stringify(result)}`);
  }
  return result.id;
}

describe.skipIf(!env || !service)("seasonal prices against local Supabase", () => {
  // The tenant cascades its property, unit and periods; afterAll deletes it and the user.
  const createdUsers: string[] = [];
  const createdEmails: string[] = [];
  const createdTenants: string[] = [];

  afterAll(async () => {
    if (!service) return;
    const leftovers = await cleanupFixture(service, {
      tenantIds: createdTenants,
      userIds: createdUsers,
      emails: createdEmails,
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
  });

  it("names the overlapping period from the 23P01 refusal and detects a lost update", async () => {
    if (!env) return;

    const email = `season-owner-${randomUUID()}@test.local`;
    createdEmails.push(email);
    const owner = await loginWithOtp(env, email);
    createdUsers.push(await trackUser(owner));
    const tenant = await owner.rpc("create_tenant", { name: "Season Host" });
    expect(tenant.error).toBeNull();
    createdTenants.push(tenant.data as string);

    const ownerId = createdUsers[0];
    const propertyId = createdId(await createProperty(owner, ownerId, PROPERTY));
    const unitId = createdId(await createUnit(owner, propertyId, UNIT));

    expect(
      (await addPricePeriod(owner, unitId, period("Summer", "2030-07-01", "2030-08-01"))).status,
    ).toBe("created");

    // The overlap comes back from the database, and the lookup names the other period.
    const peak = period("Peak", "2030-07-15", "2030-07-20", 18000);
    const refused = await addPricePeriod(owner, unitId, peak);
    expect(refused.status).toBe("error");
    if (refused.status !== "error") return;
    expect(refused.error.code).toBe("23P01");
    expect(await pricePeriodErrorText(owner, unitId, peak, refused.error)).toBe(
      "These dates overlap Summer.",
    );

    // Back to back is allowed.
    expect(
      (await addPricePeriod(owner, unitId, period("September", "2030-08-01", "2030-09-01"))).status,
    ).toBe("created");

    const periods = await loadPricePeriods(owner, unitId);
    expect(periods.map((row) => row.name)).toEqual(["Summer", "September"]);
    const summer = periods[0];

    // Two edits from the same loaded version: the second is a conflict.
    const first = await updatePricePeriod(
      owner,
      unitId,
      summer.id,
      summer.updated_at,
      period("Summer", "2030-07-01", "2030-08-01", 15000),
    );
    expect(first.status).toBe("saved");
    const second = await updatePricePeriod(
      owner,
      unitId,
      summer.id,
      summer.updated_at,
      period("Summer", "2030-07-01", "2030-08-01", 16000),
    );
    expect(second.status).toBe("conflict");
    expect((await loadPricePeriods(owner, unitId))[0].nightly_price_cents).toBe(15000);

    // An edit onto September is refused and names September, never the edited period.
    const fresh = (await loadPricePeriods(owner, unitId))[0];
    const moved = period("Summer", "2030-07-01", "2030-08-05", 15000);
    const onto = await updatePricePeriod(owner, unitId, summer.id, fresh.updated_at, moved);
    expect(onto.status).toBe("error");
    if (onto.status !== "error") return;
    expect(await pricePeriodErrorText(owner, unitId, moved, onto.error, summer.id)).toBe(
      "These dates overlap September.",
    );
  });

  it("refuses a unit currency change while the unit has a season (issue #151)", async () => {
    if (!env) return;

    const email = `season-currency-${randomUUID()}@test.local`;
    createdEmails.push(email);
    const owner = await loginWithOtp(env, email);
    const ownerId = await trackUser(owner);
    createdUsers.push(ownerId);
    const tenant = await owner.rpc("create_tenant", { name: "Season Currency Host" });
    expect(tenant.error).toBeNull();
    createdTenants.push(tenant.data as string);

    const propertyId = createdId(await createProperty(owner, ownerId, PROPERTY));
    const unitId = createdId(await createUnit(owner, propertyId, UNIT));
    expect(
      (await addPricePeriod(owner, unitId, period("Summer", "2030-07-01", "2030-08-01"))).status,
    ).toBe("created");

    // A direct update, bypassing the app pre-check as a racing tab would.
    const changed = await owner
      .from("property_unit")
      .update({ currency: "USD" })
      .eq("id", unitId)
      .select("id");
    expect(changed.error?.code).toBe("23503");
    expect(isSeasonalCurrencyLocked(changed.error)).toBe(true);

    const unit = await owner.from("property_unit").select("currency").eq("id", unitId).single();
    expect(unit.data?.currency).toBe("EUR");
    const seasons = await owner
      .from("price_period")
      .select("currency")
      .eq("property_unit_id", unitId);
    expect(seasons.data).toEqual([{ currency: "EUR" }]);
  });
});
