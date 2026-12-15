import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { mintTenantToken } from "@/tenant-agent/agent-token";
import { toPgVector } from "@/tenant-agent/embeddings";
import { localAgentStack } from "./local-stack";

// The knowledge base write and search path with real tokens against the local stack and the
// seeded demo tenants: compare-and-set through PostgREST, vector serialization, and match_kb
// isolation. Anon key and minted tokens only, never the service role. Skips like
// agent-token.integration.test.ts.

const stack = await localAgentStack();
if (!stack.ready) {
  console.warn(`[kb-search.integration] skipped: ${stack.reason}`);
}

const TENANT_1 = {
  tenantId: "5eed0000-0000-4000-8000-000000000001",
  propertyId: "5eed0000-0000-4000-8000-000000000011",
  unitId: "5eed0000-0000-4000-8000-000000000021",
};
const TENANT_2 = {
  tenantId: "5eed0000-0000-4000-8000-000000000002",
  propertyId: "5eed0000-0000-4000-8000-000000000012",
  unitId: "5eed0000-0000-4000-8000-000000000023",
};

// The same deterministic vector for both tenants' entries and the query: only isolation can keep
// one tenant's row out of the other's search.
const VECTOR = Array.from({ length: 1536 }, (_, i) => (i % 7 === 0 ? 1 : 0));

describe.skipIf(!stack.ready)("knowledge base search against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;

  function asTenant(tenantId: string): SupabaseClient {
    const token = mintTenantToken(tenantId, ready.key);
    return createClient(ready.url, ready.anonKey, {
      accessToken: async () => token,
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async function seedEntry(scope: typeof TENANT_1): Promise<{ id: string; content_hash: string }> {
    const { data, error } = await asTenant(scope.tenantId)
      .from("kb_document")
      .select("id, content_hash")
      .eq("property_id", scope.propertyId)
      .is("property_unit_id", null)
      .order("id")
      .limit(1);
    expect(error).toBeNull();
    const row = data?.[0] as { id: string; content_hash: string } | undefined;
    if (!row) {
      throw new Error(
        "The demo seed is missing: run yarn supabase db reset to load supabase/seed.sql",
      );
    }
    return row;
  }

  async function embed(tenantId: string, id: string, hash: string): Promise<number> {
    const { data, error } = await asTenant(tenantId)
      .from("kb_document")
      .update({ embedding: toPgVector(VECTOR), embedded_hash: hash })
      .eq("id", id)
      .eq("content_hash", hash)
      .select("id");
    expect(error).toBeNull();
    return (data ?? []).length;
  }

  async function search(tenantId: string, scope: typeof TENANT_1): Promise<string[]> {
    const { data, error } = await asTenant(tenantId).rpc("match_kb", {
      query_embedding: toPgVector(VECTOR),
      property_id: scope.propertyId,
      property_unit_id: scope.unitId,
    });
    expect(error).toBeNull();
    return ((data ?? []) as { id: string }[]).map((row) => row.id);
  }

  it("saves embeddings with compare-and-set and keeps each tenant's search to its own rows", async () => {
    const one = await seedEntry(TENANT_1);
    const two = await seedEntry(TENANT_2);

    expect(await embed(TENANT_1.tenantId, one.id, "not-the-current-hash")).toBe(0);
    expect(await embed(TENANT_1.tenantId, one.id, one.content_hash)).toBe(1);
    expect(await embed(TENANT_2.tenantId, two.id, two.content_hash)).toBe(1);
    expect(await embed(TENANT_2.tenantId, one.id, one.content_hash)).toBe(0);

    expect(await search(TENANT_2.tenantId, TENANT_1)).toEqual([]);
    const twoIds = await search(TENANT_2.tenantId, TENANT_2);
    expect(twoIds).toContain(two.id);
    expect(twoIds).not.toContain(one.id);
    const oneIds = await search(TENANT_1.tenantId, TENANT_1);
    expect(oneIds).toContain(one.id);
    expect(oneIds).not.toContain(two.id);
  });

  it("refuses a tenant token edit of the entry text", async () => {
    const one = await seedEntry(TENANT_1);
    const { error } = await asTenant(TENANT_1.tenantId)
      .from("kb_document")
      .update({ body: "Changed by the agent." })
      .eq("id", one.id);
    expect(error?.code).toBe("42501");
  });
});
