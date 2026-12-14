import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { isDuplicateUnitName } from "@/lib/db-errors";
import { INITIAL_FORM_STATE, formView, nextFormState } from "@/lib/form-state";
import {
  unitFormValues,
  type KbValue,
  type PropertyValue,
  type UnitValue,
} from "@/lib/form-values";
import {
  createKbEntry,
  createProperty,
  createUnit,
  deleteKbEntry,
  deleteUnit,
  loadKbForEdit,
  loadPropertyForEdit,
  loadUnitForEdit,
  updateKbEntry,
  updateProperty,
  updateUnit,
} from "@/lib/host-content";
import { CONFLICT_TEXT } from "@/lib/optimistic-update";
import { DEMO_SEED } from "./demo-seed";
import { localSupabase, loginWithOtp } from "./local-supabase";

// Host content editing (issue #26) through the real API and session: create and edit, the lost
// update race (updated_at with microseconds and +00:00 through PostgREST), the duplicate unit
// name, staff vs owner and host isolation. Calls the host-content functions directly; the server
// actions need Next cookies.

const env = await localSupabase();
if (!env) {
  console.warn(
    "Skipping host content integration test: local Supabase is not running (yarn supabase start)",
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
  return { title, body: `${title} body`, property_unit_id: unitId };
}

function createdId(result: Awaited<ReturnType<typeof createUnit>>): string {
  if (result.status !== "created") {
    throw new Error(`expected created, got ${JSON.stringify(result)}`);
  }
  return result.id;
}

async function userId(client: SupabaseClient): Promise<string> {
  const { data } = await client.auth.getUser();
  if (!data.user) throw new Error("not logged in");
  return data.user.id;
}

describe.skipIf(!env)("host content editing against local Supabase", () => {
  it("creates, edits, detects lost updates and duplicate names, and respects roles", async () => {
    if (!env) return;

    const owner = await loginWithOtp(env, freshEmail("content-owner"));
    const ownerId = await userId(owner);
    // Every property this test creates; deleted at the end (units and kb entries cascade).
    const created: string[] = [];
    try {
      // Without a tenant, no property.
      expect((await createProperty(owner, ownerId, PROPERTY)).status).toBe("not_allowed");

      const tenant = await owner.rpc("create_tenant", { name: "Content Host" });
      expect(tenant.error).toBeNull();

      const propertyId = createdId(await createProperty(owner, ownerId, PROPERTY));
      created.push(propertyId);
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

      // A millisecond-truncated version (a Date round trip) never matches.
      const fresh = (await loadUnitForEdit(owner, unitId))?.updated_at as string;
      const truncated = new Date(fresh).toISOString();
      if (truncated !== fresh) {
        expect((await updateUnit(owner, unitId, truncated, unitValue("Loft"))).status).toBe(
          "conflict",
        );
      }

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
      created.push(otherPropertyId);
      expect((await createUnit(owner, otherPropertyId, unitValue("Loft"))).status).toBe("created");

      // A kb entry of this property cannot point at a unit of the other property.
      const otherUnit = (await loadPropertyForEdit(owner, otherPropertyId))?.units[0]?.id as string;
      expect((await createKbEntry(owner, propertyId, kbValue("Crossed", otherUnit))).status).toBe(
        "bad_unit",
      );

      // Staff: edit units and add kb entries; no unit create, no delete.
      const staff = await loginWithOtp(env, freshEmail("content-staff"));
      const staffId = await userId(staff);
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
      expect((await createKbEntry(staff, propertyId, kbValue("Staff entry"))).status).toBe(
        "created",
      );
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
      expect((await createUnit(hostB, propertyId, unitValue("Sneaky"))).status).toBe("not_found");
      expect((await createKbEntry(hostB, propertyId, kbValue("Sneaky"))).status).toBe("not_found");
      expect(await loadPropertyForEdit(hostB, DEMO_SEED.hostBPropertyId)).not.toBeNull();

      // Owner deletes: the unit's kb entries go with it.
      expect((await deleteUnit(owner, unitId)).status).toBe("deleted");
      expect(await loadKbForEdit(owner, unitKbId)).toBeNull();
      expect((await deleteKbEntry(owner, wholeKbId)).status).toBe("deleted");
    } finally {
      for (const id of created) {
        const { error } = await owner.from("property").delete().eq("id", id);
        expect(error).toBeNull();
      }
    }
  });
});
