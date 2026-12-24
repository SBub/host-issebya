import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mintTenantToken } from "@/tenant-agent/agent-token";
import { toPgVector } from "@/tenant-agent/embeddings";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
  signedInClient,
} from "./fixture-tenant";
import { localAgentStack } from "./local-stack";

// The knowledge base write and search path with real tokens against the local stack:
// compare-and-set through PostgREST, vector serialization, and match_kb isolation. The test owns
// two fixture tenants (fixture-tenant.ts), each with one whole-property entry inserted by its
// owner, and deletes them in afterAll; no seeded row is read or written. The code under
// test uses the anon key and minted tokens only. Skips like agent-token.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[kb-search.integration] skipped: ${skipReason}`);
}

interface Entry {
  scope: FixtureTenant;
  id: string;
  content_hash: string;
}

// The same deterministic vector for both tenants' entries and the query: only isolation can keep
// one tenant's row out of the other's search.
const VECTOR = Array.from({ length: 1536 }, (_, i) => (i % 7 === 0 ? 1 : 0));

describe.skipIf(skipReason !== null)("knowledge base search against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const serviceReady = service as Extract<typeof service, { ready: true }>;
  let admin: SupabaseClient;
  const tenantIds: string[] = [];
  const userIds: string[] = [];
  let one: Entry;
  let two: Entry;

  async function fixtureEntry(): Promise<Entry> {
    const scope = await createFixtureTenant(admin, ready);
    tenantIds.push(scope.tenantId);
    userIds.push(scope.host.userId);
    const owner = await signedInClient(ready, scope.host);
    const { data, error } = await owner
      .from("kb_document")
      .insert({
        tenant_id: scope.tenantId,
        property_id: scope.propertyId,
        title: "Parking",
        body: "Free spot behind the house.",
      })
      .select("id, content_hash")
      .single();
    expect(error).toBeNull();
    const row = data as { id: string; content_hash: string };
    return { scope, id: row.id, content_hash: row.content_hash };
  }

  beforeAll(async () => {
    admin = createClient(serviceReady.url, serviceReady.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    one = await fixtureEntry();
    two = await fixtureEntry();
  });

  afterAll(async () => {
    const leftovers = await deleteFixture(admin, { tenantIds, userIds });
    expect(leftovers).toEqual({
      unanswered_question: 0,
      conversation: 0,
      message: 0,
      kb_document: 0,
      guest: 0,
      tenant_quota: 0,
      usage_event: 0,
      llm_call: 0,
    });
  });

  function asTenant(tenantId: string): SupabaseClient {
    const token = mintTenantToken(tenantId, ready.key);
    return createClient(ready.url, ready.anonKey, {
      accessToken: async () => token,
      auth: { persistSession: false, autoRefreshToken: false },
    });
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

  async function search(tenantId: string, scope: FixtureTenant): Promise<string[]> {
    const { data, error } = await asTenant(tenantId).rpc("match_kb", {
      query_embedding: toPgVector(VECTOR),
      property_id: scope.propertyId,
      property_unit_id: scope.unitId,
      exclude_private_shared: true,
    });
    expect(error).toBeNull();
    return ((data ?? []) as { id: string }[]).map((row) => row.id);
  }

  async function privateShared(tenantId: string, scope: FixtureTenant): Promise<unknown[]> {
    const { data, error } = await asTenant(tenantId).rpc("match_kb_private_shared", {
      query_embedding: toPgVector(VECTOR),
      property_id: scope.propertyId,
      property_unit_id: scope.unitId,
    });
    expect(error).toBeNull();
    return (data ?? []) as unknown[];
  }

  it("saves embeddings with compare-and-set and keeps each tenant's search to its own rows", async () => {
    const t1 = one.scope.tenantId;
    const t2 = two.scope.tenantId;
    expect(await embed(t1, one.id, "not-the-current-hash")).toBe(0);
    expect(await embed(t1, one.id, one.content_hash)).toBe(1);
    expect(await embed(t2, two.id, two.content_hash)).toBe(1);
    expect(await embed(t2, one.id, one.content_hash)).toBe(0);

    expect(await search(t2, one.scope)).toEqual([]);
    const twoIds = await search(t2, two.scope);
    expect(twoIds).toContain(two.id);
    expect(twoIds).not.toContain(one.id);
    const oneIds = await search(t1, one.scope);
    expect(oneIds).toContain(one.id);
    expect(oneIds).not.toContain(two.id);
    expect(await privateShared(t1, one.scope)).toEqual([]);
    expect(await privateShared(t2, one.scope)).toEqual([]);
  });

  it("refuses a tenant token edit of the entry text", async () => {
    const { error } = await asTenant(one.scope.tenantId)
      .from("kb_document")
      .update({ body: "Changed by the agent." })
      .eq("id", one.id);
    expect(error?.code).toBe("42501");
  });
});
