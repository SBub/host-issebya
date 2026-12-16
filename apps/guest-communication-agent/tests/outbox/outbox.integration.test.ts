import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { localServiceStack } from "./local-service-stack";

// claim_outbox through the service role RPC against the local stack. The test owns its tenant and
// rows and deletes them afterwards. It claims through claim_outbox's test-only only_tenant and as_of,
// so it only ever claims its own rows; they are due (and their leases expire) only in 2999, so a
// running local outbox worker never sees or takes them. The overlap guarantee lives in
// supabase/tests/outbox_claim_concurrent.test.sql. Never calls a provider.

const stack = await localServiceStack();
if (!stack.ready) {
  console.warn(`[outbox.integration] skipped: ${stack.reason}`);
}

const FUTURE = Date.parse("2999-01-01T00:00:00Z");
const AS_OF = "2999-06-01T00:00:00Z";

interface ClaimedRow {
  id: string;
  status: string;
  attempts: number;
}

describe.skipIf(!stack.ready)("claim_outbox against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const tenantId = randomUUID();
  let inserted: string[] = [];

  function serviceClient(): SupabaseClient {
    return createClient(ready.url, ready.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async function insertRows(
    rows: { status?: string; attempts?: number; locked_until?: string }[],
  ): Promise<string[]> {
    const values = rows.map((row, index) => ({
      id: randomUUID(),
      tenant_id: tenantId,
      kind: "host_new_question",
      dedupe_key: `test-${randomUUID()}`,
      send_after: new Date(FUTURE + index * 1000).toISOString(),
      ...row,
    }));
    const { error } = await serviceClient().from("outbox").insert(values);
    expect(error).toBeNull();
    const ids = values.map((value) => value.id);
    inserted.push(...ids);
    return ids;
  }

  async function claim(batchSize: number, ownIds: string[]): Promise<ClaimedRow[]> {
    const { data, error } = await serviceClient().rpc("claim_outbox", {
      batch_size: batchSize,
      only_tenant: tenantId,
      as_of: AS_OF,
    });
    expect(error).toBeNull();
    const claimed = (data ?? []) as ClaimedRow[];
    for (const row of claimed) {
      expect(ownIds).toContain(row.id);
    }
    return claimed;
  }

  beforeAll(async () => {
    const { error } = await serviceClient()
      .from("tenant")
      .insert({ id: tenantId, name: `Outbox test ${tenantId.slice(0, 8)}` });
    expect(error).toBeNull();
  });

  afterEach(async () => {
    if (inserted.length > 0) {
      const { error } = await serviceClient().from("outbox").delete().in("id", inserted);
      expect(error).toBeNull();
      inserted = [];
    }
  });

  afterAll(async () => {
    const service = serviceClient();
    expect((await service.from("tenant").delete().eq("id", tenantId)).error).toBeNull();
    const { count, error } = await service
      .from("outbox")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId);
    expect(error).toBeNull();
    expect(count).toBe(0);
  });

  it("claims its own due rows", async () => {
    const ids = await insertRows([{}, {}, {}]);
    const claimed = await claim(3, ids);
    expect(new Set(claimed.map((row) => row.id))).toEqual(new Set(ids));
    for (const row of claimed) {
      expect(row).toMatchObject({ status: "sending", attempts: 1 });
    }
    const { data, error } = await serviceClient()
      .from("outbox")
      .select("locked_until")
      .in("id", ids);
    expect(error).toBeNull();
    const leaseEnd = Date.parse(AS_OF) + 5 * 60 * 1000;
    for (const row of data ?? []) {
      expect(Date.parse(row.locked_until as string)).toBe(leaseEnd);
    }
    expect(data).toHaveLength(3);
  });

  it("claims a sending row again once its lease expired", async () => {
    const ids = await insertRows([
      { status: "sending", attempts: 2, locked_until: new Date(FUTURE).toISOString() },
    ]);
    const claimed = await claim(1, ids);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ id: ids[0], status: "sending", attempts: 3 });
  });

  it("fails a row whose lease expired too often", async () => {
    const ids = await insertRows([
      { status: "sending", attempts: 5, locked_until: new Date(FUTURE).toISOString() },
    ]);
    expect(await claim(1, ids)).toEqual([]);
    const { data, error } = await serviceClient()
      .from("outbox")
      .select("status, attempts, last_error, locked_until")
      .eq("id", ids[0] as string)
      .single();
    expect(error).toBeNull();
    expect(data).toEqual({
      status: "failed",
      attempts: 5,
      last_error: "lease expired too often",
      locked_until: null,
    });
  });
});
