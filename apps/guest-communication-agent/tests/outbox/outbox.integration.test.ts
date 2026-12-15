import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";
import { localServiceStack } from "./local-service-stack";

// claim_outbox under real concurrency, which a single pgTAP transaction cannot show: two claims
// running at the same time never return the same row. Inserts its own rows for the demo tenant
// and deletes them at the end; never calls a provider. Other local tests may leave due rows (an
// escalation writes one), so assertions look only at this test's ids.

const stack = await localServiceStack();
if (!stack.ready) {
  console.warn(`[outbox.integration] skipped: ${stack.reason}`);
}

const DEMO_TENANT_ID = "5eed0000-0000-4000-8000-000000000001";
const CLAIM_BATCH = 100;

interface ClaimedRow {
  id: string;
  status: string;
  attempts: number;
}

describe.skipIf(!stack.ready)("claim_outbox against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const inserted: string[] = [];

  function serviceClient(): SupabaseClient {
    return createClient(ready.url, ready.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async function insertRows(
    rows: { status?: string; attempts?: number; locked_until?: string }[],
  ): Promise<string[]> {
    const past = new Date(Date.now() - 60_000).toISOString();
    const values = rows.map((row) => ({
      id: randomUUID(),
      tenant_id: DEMO_TENANT_ID,
      kind: "host_new_question",
      dedupe_key: `test-${randomUUID()}`,
      send_after: past,
      ...row,
    }));
    const { error } = await serviceClient().from("outbox").insert(values);
    expect(error).toBeNull();
    const ids = values.map((value) => value.id);
    inserted.push(...ids);
    return ids;
  }

  async function claim(client: SupabaseClient): Promise<ClaimedRow[]> {
    const { data, error } = await client.rpc("claim_outbox", { batch_size: CLAIM_BATCH });
    expect(error).toBeNull();
    return (data ?? []) as ClaimedRow[];
  }

  afterAll(async () => {
    if (inserted.length > 0) {
      await serviceClient().from("outbox").delete().in("id", inserted);
    }
  });

  it("never hands the same row to two concurrent claims", async () => {
    const ids = await insertRows(Array.from({ length: 8 }, () => ({})));
    const [first, second] = await Promise.all([claim(serviceClient()), claim(serviceClient())]);
    const firstIds = new Set(first.map((row) => row.id).filter((id) => ids.includes(id)));
    const secondIds = new Set(second.map((row) => row.id).filter((id) => ids.includes(id)));

    expect([...firstIds].filter((id) => secondIds.has(id))).toEqual([]);
    expect(new Set([...firstIds, ...secondIds])).toEqual(new Set(ids));
    for (const row of [...first, ...second].filter((claimed) => ids.includes(claimed.id))) {
      expect(row.status).toBe("sending");
      expect(row.attempts).toBe(1);
    }
  });

  it("claims a sending row again once its lease expired", async () => {
    const [id] = await insertRows([
      { status: "sending", attempts: 2, locked_until: new Date(Date.now() - 1000).toISOString() },
    ]);
    const claimed = (await claim(serviceClient())).find((row) => row.id === id);
    expect(claimed).toMatchObject({ status: "sending", attempts: 3 });
  });
});
