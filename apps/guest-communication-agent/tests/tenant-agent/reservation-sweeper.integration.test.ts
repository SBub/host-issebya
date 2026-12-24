import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgentStore } from "@/tenant-agent/agent-db";
import { localServiceStack } from "../outbox/local-service-stack";
import { createFixtureTenant, deleteFixture, type FixtureTenant } from "./fixture-tenant";
import { localAgentStack } from "./local-stack";

// Stale reservations and reruns against the local stack (issue #76): sweep_stale_reservations
// charges an answered stale reservation and releases an unanswered one, quota_drift stays empty,
// and a released reply is reserved again by a rerun. The test owns its tenant (fixture-tenant.ts)
// and every sweep passes only_tenant, so it never touches another test's or the seed's rows. The
// service role only sets up, sweeps and reads the true state. Skips like
// plan-limits.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[reservation-sweeper.integration] skipped: ${skipReason}`);
}

const turn = {
  messages: [],
  model: "test-model",
  input_tokens: 10,
  output_tokens: 5,
  started_at: null,
  finished_at: null,
  fallback: false,
};

describe.skipIf(skipReason !== null)("reservation sweeper against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;
  const serviceReady = service as Extract<typeof service, { ready: true }>;
  const userIds: string[] = [];
  let admin: SupabaseClient;
  let fixture: FixtureTenant;

  beforeAll(async () => {
    admin = createClient(serviceReady.url, serviceReady.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    fixture = await createFixtureTenant(admin, ready);
    userIds.push(fixture.host.userId);
  });

  afterAll(async () => {
    if (!fixture) {
      return;
    }
    const leftovers = await deleteFixture(admin, { tenantIds: [fixture.tenantId], userIds });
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

  // The stack's own URL: vitest.config.ts points SUPABASE_URL at a placeholder.
  function agentClient(token: string): SupabaseClient {
    return createClient(ready.url, ready.anonKey, {
      accessToken: async () => token,
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async function guestMessage(): Promise<{ conversationId: string; messageId: string }> {
    const guest = createClient(ready.url, ready.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await guest.auth.signUp({
      email: `reservation-sweeper-${randomUUID()}@test.local`,
      password: randomUUID(),
    });
    expect(error).toBeNull();
    if (data.user) {
      userIds.push(data.user.id);
    }
    expect((await guest.rpc("ensure_guest", { name: null })).error).toBeNull();
    const conversation = await guest.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    expect(conversation.error).toBeNull();
    const conversationId = (conversation.data as { id: string }).id;
    const sent = await guest.rpc("send_guest_message", {
      conversation_id: conversationId,
      client_message_id: randomUUID(),
      content: "Is there parking?",
    });
    expect(sent.error).toBeNull();
    return { conversationId, messageId: (sent.data as { id: string }).id };
  }

  function storeFor(conversationId: string) {
    return createAgentStore({ tenantId: fixture.tenantId, conversationId }, ready.key, agentClient);
  }

  async function used(): Promise<number> {
    const { data, error } = await admin
      .from("tenant_quota")
      .select("used")
      .eq("tenant_id", fixture.tenantId)
      .single();
    expect(error).toBeNull();
    return (data as { used: number }).used;
  }

  async function eventStatus(messageId: string): Promise<string | null> {
    const { data, error } = await admin
      .from("usage_event")
      .select("status")
      .eq("message_id", messageId)
      .maybeSingle();
    expect(error).toBeNull();
    return (data as { status: string } | null)?.status ?? null;
  }

  // Setup only: a reservation no run settled, three hours old.
  async function makeStale(messageId: string): Promise<void> {
    const { error } = await admin
      .from("usage_event")
      .update({
        status: "reserved",
        updated_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
      })
      .eq("message_id", messageId);
    expect(error).toBeNull();
  }

  it("charges an answered stale reservation and releases an unanswered one", async () => {
    const answered = await guestMessage();
    const unanswered = await guestMessage();
    await storeFor(answered.conversationId).reserveReply(answered.messageId);
    await storeFor(unanswered.conversationId).reserveReply(unanswered.messageId);
    await storeFor(answered.conversationId).saveReply(
      answered.messageId,
      "Yes, in the courtyard.",
      turn,
    );
    await makeStale(answered.messageId);
    await makeStale(unanswered.messageId);
    const before = await used();

    const swept = await admin.rpc("sweep_stale_reservations", { only_tenant: fixture.tenantId });
    expect(swept.error).toBeNull();
    expect(swept.data).toEqual([{ released: 1, charged: 1 }]);
    expect(await eventStatus(answered.messageId)).toBe("charged");
    expect(await eventStatus(unanswered.messageId)).toBe("released");
    expect(await used()).toBe(before - 1);

    const drift = await admin.rpc("quota_drift", { only_tenant: fixture.tenantId });
    expect(drift.error).toBeNull();
    expect(drift.data).toEqual([]);
  });

  it("reserves a released reply again on a rerun", async () => {
    const { conversationId, messageId } = await guestMessage();
    const store = storeFor(conversationId);
    const before = await used();
    expect(await store.reserveReply(messageId)).toMatchObject({ status: "reserved" });
    expect(await store.releaseReply(messageId)).toBe(true);
    expect(await store.reserveReply(messageId)).toMatchObject({
      status: "reserved",
      used: before + 1,
    });
    expect(await eventStatus(messageId)).toBe("reserved");
    expect(await used()).toBe(before + 1);
  });
});
