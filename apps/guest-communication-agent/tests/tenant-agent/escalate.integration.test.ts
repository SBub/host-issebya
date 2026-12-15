import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { createAgentStore } from "@/tenant-agent/agent-db";
import { localAgentStack } from "./local-stack";

// escalate_to_host's write path with real conversation tokens against the local stack: a repeat
// returns the same question, and another conversation's token of the same tenant cannot escalate
// the message. Guests sign up with a password (local stack, confirmations off) and send through the
// app's own RPCs. Anon key and minted tokens only, never the service role. Skips like
// kb-search.integration.test.ts.

const stack = await localAgentStack();
if (!stack.ready) {
  console.warn(`[escalate.integration] skipped: ${stack.reason}`);
}

const DEMO_TENANT_ID = "5eed0000-0000-4000-8000-000000000001";
const DEMO_CHAT_UNIT_ID = "5eed0000-0000-4000-8000-000000000021";

describe.skipIf(!stack.ready)("escalate_to_host against the local stack", () => {
  const ready = stack as Extract<typeof stack, { ready: true }>;

  // The stack's own URL: vitest.config.ts points SUPABASE_URL at a placeholder.
  function agentClient(token: string): SupabaseClient {
    return createClient(ready.url, ready.anonKey, {
      accessToken: async () => token,
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async function newGuest(): Promise<SupabaseClient> {
    const client = createClient(ready.url, ready.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await client.auth.signUp({
      email: `escalate-${randomUUID()}@test.local`,
      password: randomUUID(),
    });
    expect(error).toBeNull();
    expect((await client.rpc("ensure_guest", { name: null })).error).toBeNull();
    return client;
  }

  async function guestMessage(
    guest: SupabaseClient,
  ): Promise<{ conversationId: string; messageId: string }> {
    const conversation = await guest.rpc("ensure_conversation", {
      property_unit_id: DEMO_CHAT_UNIT_ID,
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

  it("records one question per guest message and only for its own conversation", async () => {
    const first = await guestMessage(await newGuest());
    const other = await guestMessage(await newGuest());

    const store = createAgentStore(
      { tenantId: DEMO_TENANT_ID, conversationId: first.conversationId },
      ready.key,
      agentClient,
    );
    const id = await store.escalate(first.messageId, "Is there a sauna nearby?");
    expect(await store.escalate(first.messageId, "Another wording")).toBe(id);

    const otherStore = createAgentStore(
      { tenantId: DEMO_TENANT_ID, conversationId: other.conversationId },
      ready.key,
      agentClient,
    );
    await expect(otherStore.escalate(first.messageId, "Sneaky")).rejects.toThrow(
      /message not found/,
    );
  });
});
