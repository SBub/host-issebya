import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAgentStore } from "@/tenant-agent/agent-db";
import { localServiceStack } from "../outbox/local-service-stack";
import {
  createFixtureTenant,
  deleteFixture,
  type FixtureTenant,
  signedInClient,
} from "./fixture-tenant";
import { localAgentStack } from "./local-stack";

// escalate_to_host's write path with real conversation tokens against the local stack: a repeat
// returns the same question, another conversation's token of the same tenant cannot escalate the
// message, and a double submit of the host's answer returns the first result even when both calls
// race. The test owns its tenant, unit, guests and questions (fixture-tenant.ts) and deletes them
// all in afterAll. Guests sign up with a password (local stack, confirmations off) and send
// through the app's own RPCs; the code under test uses the anon key, minted tokens or a user
// session, the service role only sets up and tears down. Skips like kb-search.integration.test.ts.

const stack = await localAgentStack();
const service = await localServiceStack();
const skipReason = !stack.ready ? stack.reason : !service.ready ? service.reason : null;
if (skipReason) {
  console.warn(`[escalate.integration] skipped: ${skipReason}`);
}

describe.skipIf(skipReason !== null)("escalate_to_host against the local stack", () => {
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

  function anonClient(): SupabaseClient {
    return createClient(ready.url, ready.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  // The stack's own URL: vitest.config.ts points SUPABASE_URL at a placeholder.
  function agentClient(token: string): SupabaseClient {
    return createClient(ready.url, ready.anonKey, {
      accessToken: async () => token,
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async function newGuest(): Promise<SupabaseClient> {
    const client = anonClient();
    const { data, error } = await client.auth.signUp({
      email: `escalate-${randomUUID()}@test.local`,
      password: randomUUID(),
    });
    expect(error).toBeNull();
    if (data.user) {
      userIds.push(data.user.id);
    }
    expect((await client.rpc("ensure_guest", { name: null })).error).toBeNull();
    return client;
  }

  async function guestMessage(
    guest: SupabaseClient,
  ): Promise<{ conversationId: string; messageId: string }> {
    const conversation = await guest.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    expect(conversation.error).toBeNull();
    const conversationId = (conversation.data as { id: string }).id;
    const sent = await guest.rpc("send_guest_message", {
      conversation_id: conversationId,
      client_message_id: randomUUID(),
      content: "Is there a sauna nearby?",
    });
    expect(sent.error).toBeNull();
    return { conversationId, messageId: (sent.data as { id: string }).id };
  }

  function storeFor(conversationId: string) {
    return createAgentStore({ tenantId: fixture.tenantId, conversationId }, ready.key, agentClient);
  }

  it("records one question per guest message and only for its own conversation", async () => {
    const first = await guestMessage(await newGuest());
    const other = await guestMessage(await newGuest());

    const store = storeFor(first.conversationId);
    const id = await store.escalate(first.messageId, "Is there a sauna nearby?");
    expect(await store.escalate(first.messageId, "Another wording")).toBe(id);
    expect(await store.isEscalated(first.messageId)).toBe(true);

    const otherStore = storeFor(other.conversationId);
    await expect(otherStore.escalate(first.messageId, "Sneaky")).rejects.toThrow(
      /message not found/,
    );
    expect(await otherStore.isEscalated(other.messageId)).toBe(false);
  });

  it("a double submit by the same host returns the first answer, also when both calls race", async () => {
    const asked = await guestMessage(await newGuest());
    const questionId = await storeFor(asked.conversationId).escalate(
      asked.messageId,
      "Is there a sauna nearby?",
    );

    const host = await signedInClient(ready, fixture.host);

    const clientMessageId = randomUUID();
    const answer = () =>
      host.rpc("answer_unanswered_question", {
        question_id: questionId,
        answer: "No sauna, but a spa in town.",
        client_message_id: clientMessageId,
        save_to_kb: false,
      });
    const [one, two] = await Promise.all([answer(), answer()]);
    expect(one.error).toBeNull();
    expect(two.error).toBeNull();
    const first = one.data as { status: string; message_id: string };
    const second = two.data as { status: string; message_id: string };
    expect(first.status).toBe("answered");
    expect(second.status).toBe("answered");
    expect(second.message_id).toBe(first.message_id);

    const messages = await host
      .from("message")
      .select("id")
      .eq("client_message_id", clientMessageId);
    expect(messages.error).toBeNull();
    expect(messages.data).toEqual([{ id: first.message_id }]);
  });
});
