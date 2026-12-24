import { beforeEach, describe, expect, it, vi } from "vitest";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import { CONFLICT_TEXT, STALE_FORM_TEXT } from "@/lib/optimistic-update";
import { fakeSupabase, ok, type FakeCall, type FakeHandler } from "@/testing/fake-supabase";

const PROPERTY_ID = "00000000-0000-0000-0001-00000000000a";
const TENANT_ID = "00000000-0000-0000-0000-00000000000a";
const FORGED = "00000000-0000-0000-0000-00000000000b";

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

const { createPropertyAction, updatePropertyAction } =
  await import("@/app/dashboard/properties/actions");

function use(handler: FakeHandler): FakeCall[] {
  const fake = fakeSupabase(handler);
  state.client = fake.client;
  return fake.calls;
}

function propertyForm(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.set(key, value);
  }
  return data;
}

describe("property actions", () => {
  beforeEach(() => {
    state.client = null;
  });

  it("creates the property in the caller's owned tenant, ignoring a forged tenant_id", async () => {
    const calls = use((call) => {
      if (call.table === "tenant_member") return ok({ tenant_id: TENANT_ID });
      return ok({ id: PROPERTY_ID });
    });
    await expect(
      createPropertyAction(
        INITIAL_FORM_STATE,
        propertyForm({ name: "House", address: "", timezone: "UTC", tenant_id: FORGED }),
      ),
    ).rejects.toThrow(`REDIRECT:/dashboard/properties/${PROPERTY_ID}`);
    const membership = calls.find((call) => call.table === "tenant_member");
    expect(membership?.filters).toContainEqual(["role", "owner"]);
    expect(calls.find((call) => call.op === "insert")?.payload).toEqual({
      tenant_id: TENANT_ID,
      name: "House",
      address: null,
      timezone: "UTC",
    });
  });

  it("tells staff that only owners add a property", async () => {
    const calls = use(() => ok(null));
    const result = await createPropertyAction(
      INITIAL_FORM_STATE,
      propertyForm({ name: "House", timezone: "UTC" }),
    );
    expect(result).toMatchObject({ status: "error", message: "Only owners can add a property." });
    expect(calls.some((call) => call.op === "insert")).toBe(false);
  });

  it("returns a conflict and keeps the input and the loaded version", async () => {
    use((call) => (call.op === "update" ? ok([]) : ok({ id: PROPERTY_ID })));
    const result = await updatePropertyAction(
      PROPERTY_ID,
      INITIAL_FORM_STATE,
      propertyForm({ name: "Mine", timezone: "UTC", loaded_updated_at: "v1" }),
    );
    expect(result).toMatchObject({ status: "conflict", message: CONFLICT_TEXT, updatedAt: "v1" });
    expect(result.values?.name).toBe("Mine");
  });

  it("maps a time zone refused by the database to a form error", async () => {
    use(() => ({ data: null, error: { code: "23514", message: "property_timezone_check" } }));
    const result = await updatePropertyAction(
      PROPERTY_ID,
      INITIAL_FORM_STATE,
      propertyForm({ name: "Mine", timezone: "UTC", loaded_updated_at: "v1" }),
    );
    expect(result.status).toBe("error");
    expect(result.message).toContain("property_timezone_check");
  });

  for (const [label, extra] of [
    ["missing", {}],
    ["blank", { loaded_updated_at: "" }],
  ] as const) {
    it(`refuses an update with a ${label} version before any database call`, async () => {
      const calls = use(() => ok(null));
      const result = await updatePropertyAction(
        PROPERTY_ID,
        INITIAL_FORM_STATE,
        propertyForm({ name: "Mine", timezone: "UTC", ...extra }),
      );
      expect(result).toMatchObject({ status: "error", message: STALE_FORM_TEXT });
      expect(result.updatedAt).toBeUndefined();
      expect(result.values?.name).toBe("Mine");
      expect(calls).toHaveLength(0);
    });
  }
});
