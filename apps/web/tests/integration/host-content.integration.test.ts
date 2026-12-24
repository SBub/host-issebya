import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { isDuplicateUnitName } from "@/lib/db-errors";
import { INITIAL_FORM_STATE, formView, nextFormState } from "@/lib/form-state";
import {
  unitFormValues,
  type KbValue,
  type PropertyValue,
  type UnitValue,
} from "@/lib/form-values";
import {
  confirmKbEntry,
  createKbEntry,
  createProperty,
  createUnit,
  deleteKbEntry,
  deleteUnit,
  loadKbEntries,
  loadKbForEdit,
  loadPropertyForEdit,
  loadUnitForEdit,
  updateKbEntry,
  updateProperty,
  updateUnit,
} from "@/lib/host-content";
import { CONFLICT_TEXT } from "@/lib/optimistic-update";
import { DEMO_SEED } from "./demo-seed";
import { cleanupFixture, localServiceClient, trackUser } from "./fixture-tenant";
import { localSupabase, loginWithOtp, skipOrFail } from "./local-supabase";

// Host content editing (issue #26) through the real API and session: create and edit, the lost
// update race (updated_at with microseconds and +00:00 through PostgREST), the duplicate unit
// name, staff vs owner and host isolation. Calls the host-content functions directly; the server
// actions need Next cookies.

const env = await localSupabase();
if (!env) {
  skipOrFail(
    "Skipping host content integration test: local Supabase is not running (yarn supabase start)",
  );
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping host content integration test: no local service role key in yarn supabase status -o env",
  );
}

function freshEmail(role: string): string {
  return `${role}-${randomUUID()}@test.local`;
}

const PROPERTY: PropertyValue = {
  name: "Race House",
  address: "Street 1",
  timezone: "Europe/Lisbon",
};

function unitValue(name: string, overrides: Partial<UnitValue> = {}): UnitValue {
  return {
    name,
    type: "apartment",
    description: "Bright",
    max_guests: 4,
    nightly_price_cents: 12050,
    currency: "EUR",
    check_in_time: "15:00",
    check_out_time: "11:00",
    amenities: ["Wi-Fi"],
    house_rules: null,
    chat_enabled: false,
    ...overrides,
  };
}

function kbValue(title: string, unitId: string | null = null): KbValue {
  return { title, body: `${title} body`, property_unit_id: unitId, secret: false };
}

function createdId(result: Awaited<ReturnType<typeof createUnit>>): string {
  if (result.status !== "created") {
    throw new Error(`expected created, got ${JSON.stringify(result)}`);
  }
  return result.id;
}

// A version of the same row that is never the stored microsecond value: the millisecond Date round
// trip when that changes the instant, else the same value one microsecond later. PostgREST trims
// trailing zeros of the fraction and drops it when it is zero.
function staleVersion(fresh: string): string {
  // "YYYY-MM-DDTHH:MM:SS", then an optional ".digits", then the offset.
  const secondsEnd = fresh.indexOf("T") + 9;
  const base = fresh.slice(0, secondsEnd);
  const rest = fresh.slice(secondsEnd);
  const fraction = rest.startsWith(".") ? (/^\d+/.exec(rest.slice(1))?.[0] ?? "") : "";
  const suffix = rest.slice(fraction ? fraction.length + 1 : 0);
  const micros = fraction.padEnd(6, "0").slice(0, 6);
  if (micros.slice(3) !== "000") {
    return new Date(fresh).toISOString();
  }
  const last = (Number(micros[5]) + 1) % 10;
  return `${base}.${micros.slice(0, 5)}${last}${suffix}`;
}

describe.skipIf(!env || !service)("host content editing against local Supabase", () => {
  // Every user and tenant this file creates is deleted in afterAll (the tenant's properties, units,
  // kb entries and memberships cascade). Users are found by the email recorded before their login,
  // so a login that fails midway leaves no user behind. The seeded host B is never tracked.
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
    expect(leftovers).toEqual({
      guest: 0,
      conversation: 0,
      message: 0,
      tenant: 0,
    });
  });

  it("creates, edits, detects lost updates and duplicate names, and respects roles", async () => {
    if (!env) return;

    const ownerEmail = freshEmail("content-owner");
    createdEmails.push(ownerEmail);
    const owner = await loginWithOtp(env, ownerEmail);
    const ownerId = await trackUser(owner);
    createdUsers.push(ownerId);
    // Without a tenant, no property.
    expect((await createProperty(owner, ownerId, PROPERTY)).status).toBe("not_allowed");

    const tenant = await owner.rpc("create_tenant", { name: "Content Host" });
    expect(tenant.error).toBeNull();
    createdTenants.push(tenant.data as string);

    const propertyId = createdId(await createProperty(owner, ownerId, PROPERTY));
    const unitId = createdId(await createUnit(owner, propertyId, unitValue("Loft")));
    const wholeKbId = createdId(await createKbEntry(owner, propertyId, kbValue("Parking")));
    const unitKbId = createdId(await createKbEntry(owner, propertyId, kbValue("Wi-Fi", unitId)));

    const loaded = await loadPropertyForEdit(owner, propertyId);
    expect(loaded?.property).toMatchObject({ name: "Race House", tenant_id: tenant.data });
    expect(loaded?.units.map((unit) => unit.id)).toEqual([unitId]);
    expect(loaded?.kb.map((entry) => [entry.id, entry.property_unit_id]).sort()).toEqual(
      [
        [wholeKbId, null],
        [unitKbId, unitId],
      ].sort(),
    );

    // The computed field, its sort and the embedded names through the real API. A due entry is
    // covered by supabase/tests/kb_review.test.sql: no client can write an old confirmed_at.
    expect(loaded?.kb.map((entry) => entry.kb_review_due)).toEqual([false, false]);
    expect(
      (await loadKbEntries(owner)).map((entry) => [
        entry.title,
        entry.property?.name,
        entry.property_unit?.name,
        entry.kb_review_due,
      ]),
    ).toEqual([
      ["Parking", "Race House", undefined, false],
      ["Wi-Fi", "Race House", "Loft", false],
    ]);

    // Lost update on the unit: the version has microseconds and +00:00, passed as is.
    const unit = await loadUnitForEdit(owner, unitId);
    expect(unit).not.toBeNull();
    const version = unit?.updated_at as string;
    expect(version).toMatch(/\.\d+\+00:00$/);
    const first = await updateUnit(owner, unitId, version, unitValue("Loft", { max_guests: 3 }));
    expect(first.status).toBe("saved");
    const second = await updateUnit(owner, unitId, version, unitValue("Loft", { max_guests: 9 }));
    expect(second.status).toBe("conflict");
    expect((await loadUnitForEdit(owner, unitId))?.max_guests).toBe(3);
    expect(first.status === "saved" && first.row.check_in_time).toBe("15:00:00");

    // Reload after the conflict: the form switches to the other save's values and version, and
    // the next save succeeds.
    const conflict = nextFormState(INITIAL_FORM_STATE, {
      status: "conflict",
      message: CONFLICT_TEXT,
      values: { ...unitFormValues(unit as NonNullable<typeof unit>), max_guests: "9" },
      updatedAt: version,
    });
    const reloaded = await loadUnitForEdit(owner, unitId);
    expect(reloaded).not.toBeNull();
    const reloadedRow = reloaded as NonNullable<typeof reloaded>;
    const view = formView(conflict, unitFormValues(reloadedRow), reloadedRow.updated_at);
    expect(view.values.max_guests).toBe("3");
    expect(view.updatedAt).toBe(reloadedRow.updated_at);
    expect(
      (
        await updateUnit(
          owner,
          unitId,
          view.updatedAt as string,
          unitValue("Loft", { max_guests: 5 }),
        )
      ).status,
    ).toBe("saved");

    // A version that is not the exact stored microsecond value (a Date round trip, or one
    // microsecond off) never matches.
    const fresh = (await loadUnitForEdit(owner, unitId))?.updated_at as string;
    expect((await updateUnit(owner, unitId, staleVersion(fresh), unitValue("Loft"))).status).toBe(
      "conflict",
    );

    // Lost update on the property and a kb entry.
    const propertyVersion = loaded?.property.updated_at as string;
    expect(
      (await updateProperty(owner, propertyId, propertyVersion, { ...PROPERTY, name: "First" }))
        .status,
    ).toBe("saved");
    expect(
      (await updateProperty(owner, propertyId, propertyVersion, { ...PROPERTY, name: "Second" }))
        .status,
    ).toBe("conflict");
    expect((await loadPropertyForEdit(owner, propertyId))?.property.name).toBe("First");

    const kb = await loadKbForEdit(owner, wholeKbId);
    const kbVersion = kb?.entry.updated_at as string;
    // Still true moves confirmed_at only: the form loaded before it still saves below.
    expect(await confirmKbEntry(owner, wholeKbId)).toEqual({ status: "confirmed", propertyId });
    const confirmed = (await loadKbForEdit(owner, wholeKbId))?.entry;
    expect(confirmed?.updated_at).toBe(kbVersion);
    expect(Date.parse(confirmed?.confirmed_at as string)).toBeGreaterThan(
      Date.parse(kb?.entry.confirmed_at as string),
    );
    expect((await updateKbEntry(owner, wholeKbId, kbVersion, kbValue("First kb"))).status).toBe(
      "saved",
    );
    expect((await updateKbEntry(owner, wholeKbId, kbVersion, kbValue("Second kb"))).status).toBe(
      "conflict",
    );
    expect((await loadKbForEdit(owner, wholeKbId))?.entry.title).toBe("First kb");

    // Duplicate unit name: refused in the same property, accepted in another one.
    const duplicate = await createUnit(owner, propertyId, unitValue("Loft"));
    expect(duplicate.status).toBe("error");
    expect(duplicate.status === "error" && isDuplicateUnitName(duplicate.error)).toBe(true);
    const otherPropertyId = createdId(
      await createProperty(owner, ownerId, { ...PROPERTY, name: "Other House" }),
    );
    expect((await createUnit(owner, otherPropertyId, unitValue("Loft"))).status).toBe("created");

    // A kb entry of this property cannot point at a unit of the other property.
    const otherUnit = (await loadPropertyForEdit(owner, otherPropertyId))?.units[0]?.id as string;
    expect((await createKbEntry(owner, propertyId, kbValue("Crossed", otherUnit))).status).toBe(
      "bad_unit",
    );

    // Staff: edit units and add kb entries; no unit create, no delete.
    const staffEmail = freshEmail("content-staff");
    createdEmails.push(staffEmail);
    const staff = await loginWithOtp(env, staffEmail);
    const staffId = await trackUser(staff);
    createdUsers.push(staffId);
    const added = await owner
      .from("tenant_member")
      .insert({ tenant_id: tenant.data, user_id: staffId, role: "staff" });
    expect(added.error).toBeNull();

    const staffUnit = await loadUnitForEdit(staff, unitId);
    expect(staffUnit).not.toBeNull();
    expect(
      (
        await updateUnit(
          staff,
          unitId,
          staffUnit?.updated_at as string,
          unitValue("Loft", { description: "Staff edit" }),
        )
      ).status,
    ).toBe("saved");
    expect((await createKbEntry(staff, propertyId, kbValue("Staff entry"))).status).toBe("created");
    const staffCreate = await createUnit(staff, propertyId, unitValue("Staff unit"));
    expect(staffCreate.status).toBe("error");
    expect((await createProperty(staff, staffId, PROPERTY)).status).toBe("not_allowed");
    expect((await deleteUnit(staff, unitId)).status).toBe("not_found");
    expect((await deleteKbEntry(staff, unitKbId)).status).toBe("not_found");
    expect(await loadUnitForEdit(owner, unitId)).not.toBeNull();
    expect(await loadKbForEdit(owner, unitKbId)).not.toBeNull();

    // Host B (the seeded second host) cannot load, update, delete or add to host A's rows.
    const hostB = await loginWithOtp(env, DEMO_SEED.hostBEmail);
    expect(await loadPropertyForEdit(hostB, propertyId)).toBeNull();
    expect(await loadUnitForEdit(hostB, unitId)).toBeNull();
    expect(await loadKbForEdit(hostB, unitKbId)).toBeNull();
    expect((await updateUnit(hostB, unitId, version, unitValue("Hacked"))).status).toBe(
      "not_found",
    );
    expect(
      (await updateProperty(hostB, propertyId, propertyVersion, { ...PROPERTY, name: "Hacked" }))
        .status,
    ).toBe("not_found");
    expect((await deleteUnit(hostB, unitId)).status).toBe("not_found");
    expect((await deleteKbEntry(hostB, unitKbId)).status).toBe("not_found");
    expect((await confirmKbEntry(hostB, unitKbId)).status).toBe("not_found");
    expect((await createUnit(hostB, propertyId, unitValue("Sneaky"))).status).toBe("not_found");
    expect((await createKbEntry(hostB, propertyId, kbValue("Sneaky"))).status).toBe("not_found");
    expect(await loadPropertyForEdit(hostB, DEMO_SEED.hostBPropertyId)).not.toBeNull();

    // Owner deletes: the unit's kb entries go with it.
    expect((await deleteUnit(owner, unitId)).status).toBe("deleted");
    expect(await loadKbForEdit(owner, unitKbId)).toBeNull();
    expect((await deleteKbEntry(owner, wholeKbId)).status).toBe("deleted");
  });
});
