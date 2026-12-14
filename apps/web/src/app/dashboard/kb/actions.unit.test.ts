import { beforeEach, describe, expect, it, vi } from "vitest";
import { BAD_UNIT_TEXT } from "@/lib/db-errors";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import { NOT_FOUND_TEXT, STALE_FORM_TEXT } from "@/lib/optimistic-update";
import { fakeSupabase, ok, type FakeCall, type FakeHandler } from "@/testing/fake-supabase";

const PROPERTY_ID = "00000000-0000-0000-0001-00000000000a";
const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";
const KB_ID = "00000000-0000-0000-0006-00000000000a";

const state = vi.hoisted(() => ({ client: null as unknown }));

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

const { createKbAction, deleteKbAction, updateKbAction } =
  await import("@/app/dashboard/kb/actions");

function use(handler: FakeHandler): FakeCall[] {
  const fake = fakeSupabase(handler);
  state.client = fake.client;
  return fake.calls;
}

function kbForm(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.set(key, value);
  }
  return data;
}

describe("kb actions", () => {
  beforeEach(() => {
    state.client = null;
  });

  it("stores property_unit_id null for the whole property, tenant from the parent row", async () => {
    const calls = use((call) => {
      if (call.table === "property") return ok({ id: PROPERTY_ID, tenant_id: TENANT_ID });
      return ok({ id: KB_ID });
    });
    await expect(
      createKbAction(
        PROPERTY_ID,
        INITIAL_FORM_STATE,
        kbForm({ title: "Parking", body: "Yard", applies_to: "", tenant_id: "forged" }),
      ),
    ).rejects.toThrow(`REDIRECT:/dashboard/properties/${PROPERTY_ID}`);
    expect(calls.find((call) => call.op === "insert")?.payload).toEqual({
      title: "Parking",
      body: "Yard",
      property_unit_id: null,
      tenant_id: TENANT_ID,
      property_id: PROPERTY_ID,
    });
  });

  it("refuses a unit that is not part of the property", async () => {
    const calls = use((call) => {
      if (call.table === "property") return ok({ id: PROPERTY_ID, tenant_id: TENANT_ID });
      if (call.table === "property_unit") return ok(null);
      throw new Error("no insert expected");
    });
    const result = await createKbAction(
      PROPERTY_ID,
      INITIAL_FORM_STATE,
      kbForm({ title: "Wi-Fi", body: "Code", applies_to: UNIT_ID }),
    );
    expect(result).toMatchObject({ status: "error", message: BAD_UNIT_TEXT });
    expect(calls.some((call) => call.op === "insert")).toBe(false);
  });

  it("reports not found when the property is hidden", async () => {
    use(() => ok(null));
    const result = await createKbAction(
      PROPERTY_ID,
      INITIAL_FORM_STATE,
      kbForm({ title: "T", body: "B", applies_to: "" }),
    );
    expect(result).toMatchObject({ status: "not_found", message: NOT_FOUND_TEXT });
  });

  it("reports not found on update when the entry was deleted", async () => {
    // The update matches no row and the re-read finds none: deleted meanwhile.
    use(() => ok(null));
    const result = await updateKbAction(
      KB_ID,
      INITIAL_FORM_STATE,
      kbForm({ title: "T", body: "B", applies_to: "", loaded_updated_at: "v1" }),
    );
    expect(result).toMatchObject({ status: "not_found", updatedAt: "v1" });
    expect(result.values?.title).toBe("T");
  });

  it("reports not found when a delete removes no row", async () => {
    use(() => ok([]));
    await expect(deleteKbAction(KB_ID)).rejects.toThrow("NOT_FOUND");
  });

  for (const [label, extra] of [
    ["missing", {}],
    ["blank", { loaded_updated_at: "" }],
  ] as const) {
    it(`refuses an update with a ${label} version before any database call`, async () => {
      const calls = use(() => ok(null));
      const result = await updateKbAction(
        KB_ID,
        INITIAL_FORM_STATE,
        kbForm({ title: "T", body: "B", applies_to: "", ...extra }),
      );
      expect(result).toMatchObject({ status: "error", message: STALE_FORM_TEXT });
      expect(result.updatedAt).toBeUndefined();
      expect(result.values?.title).toBe("T");
      expect(calls).toHaveLength(0);
    });
  }
});
