import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { readLoadedVersion, updateWithVersion } from "@/lib/optimistic-update";

type Result = { data: unknown; error: { code: string; message: string } | null };

// A recording stand-in for supabase.from(): records every call, returns the queued results.
function fakeClient(results: { update: Result; reread?: Result }) {
  const calls: { method: string; args: unknown[] }[] = [];
  let mode: "update" | "reread" = "reread";
  const chain = {
    update: (...args: unknown[]) => {
      calls.push({ method: "update", args });
      mode = "update";
      return chain;
    },
    select: (...args: unknown[]) => {
      calls.push({ method: "select", args });
      return chain;
    },
    eq: (...args: unknown[]) => {
      calls.push({ method: "eq", args });
      return chain;
    },
    maybeSingle: async () => results.reread ?? { data: null, error: null },
    then: (resolve: (value: Result) => unknown) =>
      Promise.resolve(
        mode === "update" ? results.update : (results.reread ?? { data: null, error: null }),
      ).then(resolve),
  };
  const client = {
    from: (table: string) => {
      calls.push({ method: "from", args: [table] });
      mode = "reread";
      return chain;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

const VERSION = "2026-12-14T10:11:12.123456+00:00";
const PATCH = { name: "New name", amenities: ["Wi-Fi"] };

describe("updateWithVersion", () => {
  it("filters on the exact loaded updated_at string and forwards the patch unchanged", async () => {
    const { client, calls } = fakeClient({
      update: { data: [{ id: "u1", updated_at: "2026-12-14T10:12:00.654321+00:00" }], error: null },
    });
    const result = await updateWithVersion(client, "property_unit", "u1", VERSION, PATCH, "id");
    expect(result).toEqual({
      status: "saved",
      row: { id: "u1", updated_at: "2026-12-14T10:12:00.654321+00:00" },
    });
    expect(calls).toContainEqual({ method: "update", args: [PATCH] });
    expect(calls).toContainEqual({ method: "eq", args: ["updated_at", VERSION] });
    expect(calls).toContainEqual({ method: "eq", args: ["id", "u1"] });
  });

  it("reports a conflict when no row matched but the row still exists", async () => {
    const { client, calls } = fakeClient({
      update: { data: [], error: null },
      reread: { data: { id: "u1" }, error: null },
    });
    const result = await updateWithVersion(client, "property", "u1", VERSION, PATCH, "id");
    expect(result).toEqual({ status: "conflict" });
    expect(calls.filter((call) => call.method === "update")).toHaveLength(1);
  });

  it("reports not found when no row matched and the row is gone or hidden", async () => {
    const { client } = fakeClient({
      update: { data: [], error: null },
      reread: { data: null, error: null },
    });
    expect(await updateWithVersion(client, "kb_document", "k1", VERSION, PATCH, "id")).toEqual({
      status: "not_found",
    });
  });

  it("applies the scope filters to the update and to the re-read", async () => {
    const { client, calls } = fakeClient({
      update: { data: [], error: null },
      reread: { data: null, error: null },
    });
    const result = await updateWithVersion(client, "price_period", "p1", VERSION, PATCH, "id", {
      property_unit_id: "unit-a",
    });
    expect(result).toEqual({ status: "not_found" });
    const scoped = calls.filter(
      (call) => call.method === "eq" && call.args[0] === "property_unit_id",
    );
    expect(scoped).toEqual([
      { method: "eq", args: ["property_unit_id", "unit-a"] },
      { method: "eq", args: ["property_unit_id", "unit-a"] },
    ]);
    const updateIndex = calls.findIndex((call) => call.method === "update");
    const rereadIndex = calls.findLastIndex((call) => call.method === "from");
    expect(calls.indexOf(scoped[0])).toBeGreaterThan(updateIndex);
    expect(calls.lastIndexOf(scoped[1])).toBeGreaterThan(rereadIndex);
  });

  it("returns a PostgREST error for the caller to map", async () => {
    const error = { code: "23505", message: "duplicate" };
    const { client } = fakeClient({ update: { data: null, error } });
    expect(await updateWithVersion(client, "property_unit", "u1", VERSION, PATCH, "id")).toEqual({
      status: "error",
      error,
    });
  });

  describe("readLoadedVersion", () => {
    function form(value?: string): FormData {
      const data = new FormData();
      if (value !== undefined) {
        data.set("loaded_updated_at", value);
      }
      return data;
    }

    it("returns null for a missing or blank version", () => {
      expect(readLoadedVersion(form())).toBeNull();
      expect(readLoadedVersion(form(""))).toBeNull();
      expect(readLoadedVersion(form("   "))).toBeNull();
    });

    it("returns the version byte for byte", () => {
      const version = "2026-12-14T10:11:12.123456+00:00";
      expect(readLoadedVersion(form(version))).toBe(version);
    });
  });
});
