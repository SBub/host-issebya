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
const notifyKbChanged = vi.hoisted(() => vi.fn(async () => undefined));
const revalidatePath = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/kb-events", () => ({ notifyKbChanged }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const { confirmKbAction, createKbAction, createKbDraftAction, deleteKbAction, updateKbAction } =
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
    notifyKbChanged.mockClear();
    revalidatePath.mockClear();
  });

  it("stores property_unit_id null for the whole property, tenant from the parent row", async () => {
    const calls = use((call) => {
      if (call.table === "property") return ok({ id: PROPERTY_ID, tenant_id: TENANT_ID });
      return ok({ id: KB_ID, content_hash: "hash-1", updated_at: "v1" });
    });
    await expect(
      createKbAction(
        PROPERTY_ID,
        INITIAL_FORM_STATE,
        kbForm({ title: "Parking", body: "Yard", applies_to: "", tenant_id: "forged" }),
      ),
    ).rejects.toThrow(`REDIRECT:/dashboard/properties/${PROPERTY_ID}?kb=saved`);
    expect(calls.find((call) => call.op === "insert")?.payload).toEqual({
      title: "Parking",
      body: "Yard",
      property_unit_id: null,
      secret: false,
      tenant_id: TENANT_ID,
      property_id: PROPERTY_ID,
    });
    expect(calls.find((call) => call.op === "insert")?.columns).toBe(
      "id, content_hash, updated_at",
    );
    expect(notifyKbChanged).toHaveBeenCalledTimes(1);
    expect(notifyKbChanged).toHaveBeenCalledWith({
      id: KB_ID,
      contentHash: "hash-1",
      updatedAt: "v1",
    });
  });

  it("sends kb/changed with the saved row's hash after an update", async () => {
    const calls = use((call) => {
      if (call.op === "update") {
        return ok([
          {
            id: KB_ID,
            tenant_id: TENANT_ID,
            property_id: PROPERTY_ID,
            property_unit_id: null,
            kind: "entry",
            title: "T",
            body: "B",
            secret: false,
            updated_at: "v2",
            content_hash: "hash-2",
          },
        ]);
      }
      throw new Error("unexpected query");
    });
    const result = await updateKbAction(
      KB_ID,
      INITIAL_FORM_STATE,
      kbForm({ title: "T", body: "B", applies_to: "", loaded_updated_at: "v1" }),
    );
    expect(result).toMatchObject({ status: "saved", updatedAt: "v2" });
    expect(calls[0]?.columns).toContain("content_hash");
    expect(notifyKbChanged).toHaveBeenCalledTimes(1);
    expect(notifyKbChanged).toHaveBeenCalledWith({
      id: KB_ID,
      contentHash: "hash-2",
      updatedAt: "v2",
    });
  });

  it("sends nothing on an update conflict", async () => {
    use((call) => (call.op === "update" ? ok([]) : ok({ id: KB_ID })));
    const result = await updateKbAction(
      KB_ID,
      INITIAL_FORM_STATE,
      kbForm({ title: "T", body: "B", applies_to: "", loaded_updated_at: "v1" }),
    );
    expect(result).toMatchObject({ status: "conflict" });
    expect(notifyKbChanged).not.toHaveBeenCalled();
  });

  it("sends nothing when a save fails", async () => {
    use((call) => {
      if (call.table === "property") return ok({ id: PROPERTY_ID, tenant_id: TENANT_ID });
      return { data: null, error: { code: "XX000", message: "boom" } };
    });
    const result = await createKbAction(
      PROPERTY_ID,
      INITIAL_FORM_STATE,
      kbForm({ title: "T", body: "B", applies_to: "" }),
    );
    expect(result).toMatchObject({ status: "error" });
    expect(notifyKbChanged).not.toHaveBeenCalled();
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
    expect(notifyKbChanged).not.toHaveBeenCalled();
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
    expect(notifyKbChanged).not.toHaveBeenCalled();
  });

  it("confirms an entry through the RPC without sending kb/changed", async () => {
    const calls = use(() => ok(PROPERTY_ID));
    await confirmKbAction(KB_ID);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      table: "rpc:confirm_kb_entry",
      payload: { kb_document_id: KB_ID },
    });
    expect(notifyKbChanged).not.toHaveBeenCalled();
    for (const path of [
      "/dashboard/kb",
      `/dashboard/kb/${KB_ID}`,
      `/dashboard/properties/${PROPERTY_ID}`,
    ]) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
  });

  it("is a 404 when the entry to confirm is gone or not the host's", async () => {
    use(() => ok(null));
    await expect(confirmKbAction(KB_ID)).rejects.toThrow("NOT_FOUND");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("is a 404 for a bad id, before any database call", async () => {
    const calls = use(() => ok(PROPERTY_ID));
    await expect(confirmKbAction("not-a-uuid")).rejects.toThrow("NOT_FOUND");
    expect(calls).toHaveLength(0);
  });

  it("throws when the confirmation fails", async () => {
    use(() => ({ data: null, error: { code: "XX000", message: "boom" } }));
    await expect(confirmKbAction(KB_ID)).rejects.toThrow("Could not confirm the entry");
  });

  it("sends nothing after a delete", async () => {
    use(() => ok([{ id: KB_ID, property_id: PROPERTY_ID }]));
    await expect(deleteKbAction(KB_ID)).rejects.toThrow(
      `REDIRECT:/dashboard/properties/${PROPERTY_ID}`,
    );
    expect(notifyKbChanged).not.toHaveBeenCalled();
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

  it("creates a split draft, notifies, and stays on the page", async () => {
    const calls = use((call) => {
      if (call.table === "property") return ok({ id: PROPERTY_ID, tenant_id: TENANT_ID });
      if (call.table === "property_unit") return ok({ id: UNIT_ID });
      return ok({ id: KB_ID, content_hash: "hash-1", updated_at: "v1" });
    });
    const result = await createKbDraftAction(
      PROPERTY_ID,
      INITIAL_FORM_STATE,
      kbForm({ title: "Key box (1A)", body: "Code 5813", applies_to: UNIT_ID, secret: "on" }),
    );
    expect(result).toMatchObject({ status: "saved", message: "Saved.", round: 1 });
    expect(result.values?.title).toBe("Key box (1A)");
    expect(calls.find((call) => call.op === "insert")?.payload).toMatchObject({
      title: "Key box (1A)",
      property_unit_id: UNIT_ID,
      secret: true,
      property_id: PROPERTY_ID,
    });
    expect(notifyKbChanged).toHaveBeenCalledTimes(1);
  });

  it("reports a split draft's errors like createKbAction, without notifying", async () => {
    use((call) => {
      if (call.table === "property") return ok({ id: PROPERTY_ID, tenant_id: TENANT_ID });
      return { data: null, error: { code: "XX000", message: "boom" } };
    });
    expect(
      await createKbDraftAction(
        PROPERTY_ID,
        INITIAL_FORM_STATE,
        kbForm({ title: "T", body: "B", applies_to: "" }),
      ),
    ).toMatchObject({ status: "error" });
    use(() => ok(null));
    expect(
      await createKbDraftAction(
        PROPERTY_ID,
        INITIAL_FORM_STATE,
        kbForm({ title: "T", body: "B", applies_to: "" }),
      ),
    ).toMatchObject({ status: "not_found", message: NOT_FOUND_TEXT });
    expect(
      await createKbDraftAction(PROPERTY_ID, INITIAL_FORM_STATE, kbForm({ title: "", body: "" })),
    ).toMatchObject({ status: "error" });
    expect(notifyKbChanged).not.toHaveBeenCalled();
    await expect(
      createKbDraftAction("not-a-uuid", INITIAL_FORM_STATE, kbForm({ title: "T", body: "B" })),
    ).rejects.toThrow("NOT_FOUND");
  });
});
