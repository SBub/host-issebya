import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgentStore } from "@/tenant-agent/agent-db";
import { mintAgentToken } from "@/tenant-agent/agent-token";
import { insertLlmCall, type LlmCallRecord } from "@/tenant-agent/llm-calls";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
  signedInClient,
} from "./fixture-tenant";
import { localAgentStack } from "./local-stack";

// Plan limits and cost tracking with real conversation tokens against the local stack (issue #59):
// a reservation is charged by the saved reply, a release gives it back once, the limit refuses a
// reservation, and llm_call rows land only in the token's own tenant. The test owns its tenant
// (fixture-tenant.ts) and deletes it in afterAll; the service role only sets up, reads the true
// counter and tears down. Skips like escalate.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[plan-limits.integration] skipped: ${skipReason}`);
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

describe.skipIf(skipReason !== null)("plan limits against the local stack", () => {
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
      email: `plan-limits-${randomUUID()}@test.local`,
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
      content: "What time is check-in?",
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

  function llmCall(conversationId: string | null): LlmCallRecord {
    const now = new Date().toISOString();
    return {
      conversationId,
      runId: `run-${randomUUID()}`,
      purpose: "guest_reply",
      model: "test-model",
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.00012,
      status: "ok",
      error: null,
      startedAt: now,
      finishedAt: now,
    };
  }

  it("charges a reserved reply when the reply is saved", async () => {
    const { conversationId, messageId } = await guestMessage();
    const store = storeFor(conversationId);
    expect(await store.reserveReply(messageId)).toEqual({
      status: "reserved",
      used: 1,
      included: 500,
    });
    expect(await store.reserveReply(messageId)).toMatchObject({ status: "reserved", used: 1 });
    await store.saveReply(messageId, "Check-in is at 15:00.", turn);
    expect(await eventStatus(messageId)).toBe("charged");
    expect(await used()).toBe(1);

    const host = await signedInClient(ready, fixture.host);
    const quota = await host.from("tenant_quota").select("used, included");
    expect(quota.error).toBeNull();
    expect(quota.data).toEqual([{ used: 1, included: 500 }]);
  });

  it("gives a released reply back once", async () => {
    const { conversationId, messageId } = await guestMessage();
    const store = storeFor(conversationId);
    const before = await used();
    await store.reserveReply(messageId);
    expect(await used()).toBe(before + 1);
    expect(await store.releaseReply(messageId)).toBe(true);
    expect(await store.releaseReply(messageId)).toBe(false);
    expect(await used()).toBe(before);
    expect(await eventStatus(messageId)).toBe("released");
  });

  it("records llm_call rows only for the token's own tenant", async () => {
    const { conversationId } = await guestMessage();
    const store = storeFor(conversationId);
    await store.recordLlmCall(llmCall(conversationId));

    const host = await signedInClient(ready, fixture.host);
    const rows = await host.from("llm_call").select("conversation_id, cost_usd");
    expect(rows.error).toBeNull();
    expect(rows.data).toEqual([{ conversation_id: conversationId, cost_usd: 0.00012 }]);

    const token = mintAgentToken({ tenantId: fixture.tenantId, conversationId }, ready.key);
    await expect(insertLlmCall(agentClient(token), randomUUID(), llmCall(null))).rejects.toThrow(
      /row-level security/,
    );
  });

  it("refuses a reservation at the limit", async () => {
    const { conversationId, messageId } = await guestMessage();
    const { error } = await admin
      .from("tenant_quota")
      .update({ included: 0, used: 0 })
      .eq("tenant_id", fixture.tenantId);
    expect(error).toBeNull();
    expect(await storeFor(conversationId).reserveReply(messageId)).toEqual({
      status: "limit_reached",
      used: 0,
      included: 0,
    });
    expect(await eventStatus(messageId)).toBe("released");
  });
});
