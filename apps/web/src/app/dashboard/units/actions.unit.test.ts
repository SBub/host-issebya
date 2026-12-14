import { beforeEach, describe, expect, it, vi } from "vitest";
import { DUPLICATE_UNIT_NAME_TEXT } from "@/lib/db-errors";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import { CONFLICT_TEXT, STALE_FORM_TEXT } from "@/lib/optimistic-update";
import { fakeSupabase, ok, type FakeCall, type FakeHandler } from "@/testing/fake-supabase";

const PROPERTY_ID = "00000000-0000-0000-0001-00000000000a";
const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const FORGED = "00000000-0000-0000-0000-00000000000b";
const VERSION = "2026-12-14T10:11:12.123456+00:00";

const state = vi.hoisted(() => ({ client: null as unknown, calls: [] as unknown[] }));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const { createUnitAction, deleteUnitAction, updateUnitAction } =
  await import("@/app/dashboard/units/actions");

function use(handler: FakeHandler): FakeCall[] {
  const fake = fakeSupabase(handler);
  state.client = fake.client;
  return fake.calls;
}

function unitForm(extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  const entries = {
    name: "Sea View",
    type: "apartment",
    description: "",
    max_guests: "4",
    nightly_price: "120",
    currency: "EUR",
    check_in_time: "",
    check_out_time: "",
    amenities: "",
    house_rules: "",
    ...extra,
  };
  for (const [key, value] of Object.entries(entries)) {
    data.set(key, value);
  }
  return data;
}

describe("unit actions", () => {
  beforeEach(() => {
    state.client = null;
  });

  it("creates a unit with tenant_id and property_id from the parent row, not the form", async () => {
    const calls = use((call) => {
      if (call.table === "property") return ok({ id: PROPERTY_ID, tenant_id: TENANT_ID });
      if (call.table === "property_unit" && call.op === "insert") return ok({ id: UNIT_ID });
      throw new Error(`unexpected ${call.table} ${call.op}`);
    });
    await expect(
      createUnitAction(
        PROPERTY_ID,
        INITIAL_FORM_STATE,
        unitForm({ tenant_id: FORGED, property_id: FORGED }),
      ),
    ).rejects.toThrow(`REDIRECT:/dashboard/units/${UNIT_ID}`);
    const insert = calls.find((call) => call.op === "insert");
    expect(insert?.payload).toMatchObject({
      tenant_id: TENANT_ID,
      property_id: PROPERTY_ID,
      name: "Sea View",
      nightly_price_cents: 12000,
    });
  });

  it("shows the duplicate name text and keeps the input", async () => {
    use((call) => {
      if (call.table === "property") return ok({ id: PROPERTY_ID, tenant_id: TENANT_ID });
      return {
        data: null,
        error: {
          code: "23505",
          message:
            'duplicate key value violates unique constraint "property_unit_property_id_name_key"',
        },
      };
    });
    const result = await createUnitAction(PROPERTY_ID, INITIAL_FORM_STATE, unitForm());
    expect(result.status).toBe("error");
    expect(result.message).toBe(DUPLICATE_UNIT_NAME_TEXT);
    expect(result.values?.name).toBe("Sea View");
  });

  it("returns a conflict with the submitted values and the loaded version, writing once", async () => {
    const calls = use((call) => {
      if (call.op === "update") return ok([]);
      return ok({ id: UNIT_ID });
    });
    const result = await updateUnitAction(
      UNIT_ID,
      INITIAL_FORM_STATE,
      unitForm({ name: "My edit", loaded_updated_at: VERSION }),
    );
    expect(result).toMatchObject({
      status: "conflict",
      message: CONFLICT_TEXT,
      updatedAt: VERSION,
      round: 1,
    });
    expect(result.values?.name).toBe("My edit");
    const updates = calls.filter((call) => call.op === "update");
    expect(updates).toHaveLength(1);
    expect(updates[0].filters).toContainEqual(["updated_at", VERSION]);
  });

  it("saves and returns the new version string", async () => {
    use(() => ok([{ id: UNIT_ID, property_id: PROPERTY_ID, updated_at: "new-version" }]));
    const result = await updateUnitAction(
      UNIT_ID,
      INITIAL_FORM_STATE,
      unitForm({ loaded_updated_at: VERSION }),
    );
    expect(result).toMatchObject({ status: "saved", updatedAt: "new-version" });
  });

  it("maps a duplicate name on update", async () => {
    use(() => ({
      data: null,
      error: { code: "23505", message: 'violates "property_unit_property_id_name_key"' },
    }));
    const result = await updateUnitAction(
      UNIT_ID,
      INITIAL_FORM_STATE,
      unitForm({ loaded_updated_at: VERSION }),
    );
    expect(result.message).toBe(DUPLICATE_UNIT_NAME_TEXT);
  });

  it("reports not found when a delete removes no row", async () => {
    use(() => ok([]));
    await expect(deleteUnitAction(UNIT_ID)).rejects.toThrow("NOT_FOUND");
  });

  it("redirects to the property after a delete", async () => {
    use(() => ok([{ id: UNIT_ID, property_id: PROPERTY_ID }]));
    await expect(deleteUnitAction(UNIT_ID)).rejects.toThrow(
      `REDIRECT:/dashboard/properties/${PROPERTY_ID}`,
    );
  });

  it("refuses an invalid id before any query", async () => {
    const calls = use(() => ok(null));
    await expect(deleteUnitAction("nope")).rejects.toThrow("NOT_FOUND");
    expect(calls).toHaveLength(0);
  });

  for (const [label, extra] of [
    ["missing", {}],
    ["blank", { loaded_updated_at: "" }],
  ] as const) {
    it(`refuses an update with a ${label} version before any database call`, async () => {
      const calls = use(() => ok(null));
      const result = await updateUnitAction(
        UNIT_ID,
        INITIAL_FORM_STATE,
        unitForm({ name: "My edit", ...extra }),
      );
      expect(result).toMatchObject({ status: "error", message: STALE_FORM_TEXT });
      expect(result.updatedAt).toBeUndefined();
      expect(result.values?.name).toBe("My edit");
      expect(calls).toHaveLength(0);
    });
  }
});
