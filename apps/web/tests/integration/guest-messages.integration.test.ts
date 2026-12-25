import { randomUUID } from "node:crypto";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadThreadMessages } from "@/app/chats/load-chats";
import { loadInboxConversations } from "@/app/dashboard/inbox/load-inbox";
import { GUEST_CHAT_SELECT } from "@/lib/guest-chats";
import { sendGuestMessage } from "@/lib/guest-messages";
import { loadMemberTenants } from "@/lib/profiles";
import {
  cleanupFixture,
  createFixtureTenant,
  localServiceClient,
  signedInClient,
  type FixtureTenant,
} from "./fixture-tenant";
import { localSupabase, loginWithOtp, type LocalSupabase, skipOrFail } from "./local-supabase";

const env = await localSupabase();
if (!env) {
  skipOrFail(
    "Skipping guest message integration test: local Supabase is not running (yarn supabase start)",
  );
}
const service = env ? await localServiceClient() : null;
if (env && !service) {
  skipOrFail(
    "Skipping guest message integration test: no local service role key in yarn supabase status -o env",
  );
}

const REALTIME_WAIT_MS = 10_000;
const SILENCE_MS = 2_000;

function freshEmail(role: string): string {
  return `${role}-${randomUUID()}@test.local`;
}

async function waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return check();
}

// Subscribes as the client's user to message inserts of one conversation and collects the ids.
async function subscribeToInserts(
  client: SupabaseClient,
  conversationId: string,
  received: string[],
): Promise<RealtimeChannel> {
  const { data } = await client.auth.getSession();
  if (!data.session) {
    throw new Error("The client has no session");
  }
  await client.realtime.setAuth(data.session.access_token);
  return new Promise((resolve, reject) => {
    const channel = client
      .channel(`message:${conversationId}:${randomUUID()}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "message",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => received.push((payload.new as { id: string }).id),
      )
      .subscribe((status, error) => {
        if (status === "SUBSCRIBED") resolve(channel);
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          reject(error ?? new Error(`Realtime subscription ${status}`));
        }
      });
  });
}

describe.skipIf(!env || !service)("guest messages against local Supabase", () => {
  // The guests chat on a fresh pro fixture tenant, never on the seeded Sea View unit. Every user
  // and tenant this file creates is deleted in afterAll (guests, conversations and messages
  // cascade).
  let fixture: FixtureTenant;
  const createdUsers: string[] = [];
  const createdEmails: string[] = [];
  const createdTenants: string[] = [];

  beforeAll(async () => {
    if (!env || !service) return;
    fixture = await createFixtureTenant(service, env);
    createdTenants.push(fixture.tenantId);
    createdUsers.push(fixture.host.userId);
  });

  afterAll(async () => {
    if (!service) return;
    const leftovers = await cleanupFixture(service, {
      tenantIds: createdTenants,
      userIds: createdUsers,
      emails: createdEmails,
    });
    expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 });
  });

  // Logs a fresh user in. Its email is recorded for deletion first: signInWithOtp creates the
  // user, so a mail read or code check that fails still leaves it findable in afterAll.
  async function freshLogin(stack: LocalSupabase, role: string): Promise<SupabaseClient> {
    const email = freshEmail(role);
    createdEmails.push(email);
    return loginWithOtp(stack, email);
  }

  it("saves a message once per client id and keeps other guests out, also on Realtime", async () => {
    if (!env) return;

    const guest1 = await freshLogin(env, "guest-msg-1");
    expect((await guest1.rpc("ensure_guest", { name: null })).error).toBeNull();
    const conversation = await guest1.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    expect(conversation.error).toBeNull();
    const conversationId = conversation.data?.id as string;

    // The same client id twice: one message, the same id and created_at.
    const clientA = randomUUID();
    const first = await sendGuestMessage(guest1, {
      conversationId,
      clientMessageId: clientA,
      content: "Hello",
    });
    const retry = await sendGuestMessage(guest1, {
      conversationId,
      clientMessageId: clientA,
      content: "Hello",
    });
    expect(first.status).toBe("sent");
    expect(retry).toEqual(first);
    const stored = await guest1.from("message").select("id").eq("client_message_id", clientA);
    expect(stored.error).toBeNull();
    expect(stored.data).toHaveLength(1);

    // Two client ids: two messages.
    const clientB = randomUUID();
    const clientC = randomUUID();
    const b = await sendGuestMessage(guest1, {
      conversationId,
      clientMessageId: clientB,
      content: "One",
    });
    const c = await sendGuestMessage(guest1, {
      conversationId,
      clientMessageId: clientC,
      content: "Two",
    });
    expect(b.status).toBe("sent");
    expect(c.status).toBe("sent");
    expect(b.status === "sent" && c.status === "sent" && b.id !== c.id).toBe(true);
    const both = await guest1
      .from("message")
      .select("id")
      .in("client_message_id", [clientB, clientC]);
    expect(both.data).toHaveLength(2);

    // Guest 2 cannot read or write guest 1's conversation.
    const guest2 = await freshLogin(env, "guest-msg-2");
    expect((await guest2.rpc("ensure_guest", { name: null })).error).toBeNull();
    const foreign = await guest2.from("message").select("id").eq("conversation_id", conversationId);
    expect(foreign.error).toBeNull();
    expect(foreign.data).toEqual([]);
    expect(
      await sendGuestMessage(guest2, {
        conversationId,
        clientMessageId: randomUUID(),
        content: "Not mine",
      }),
    ).toEqual({ status: "refused" });

    // The inbox list (loadGuestChats): one query embeds each conversation's last message, under
    // RLS. Guest 2's own conversation on the same unit never shows up in guest 1's list.
    const guest2Conversation = await guest2.rpc("ensure_conversation", {
      property_unit_id: fixture.unitId,
    });
    expect(guest2Conversation.error).toBeNull();
    const guest2ConversationId = guest2Conversation.data?.id as string;
    expect(
      (
        await sendGuestMessage(guest2, {
          conversationId: guest2ConversationId,
          clientMessageId: randomUUID(),
          content: "Guest 2 here",
        })
      ).status,
    ).toBe("sent");
    const guest1User = (await guest1.auth.getUser()).data.user;
    const guest1Profile = await guest1
      .from("guest")
      .select("id")
      .eq("user_id", guest1User?.id as string)
      .maybeSingle();
    expect(guest1Profile.error).toBeNull();
    const newest = await guest1
      .from("message")
      .select("role, content, created_at")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .single();
    expect(newest.error).toBeNull();
    const list = await guest1
      .from("conversation")
      .select(GUEST_CHAT_SELECT)
      .eq("guest_id", guest1Profile.data?.id as string)
      .order("created_at", { ascending: false })
      .order("created_at", { referencedTable: "message", ascending: false })
      .order("id", { referencedTable: "message", ascending: false })
      .limit(1, { referencedTable: "message" });
    expect(list.error).toBeNull();
    expect(list.data?.map((row) => row.id)).toEqual([conversationId]);
    expect(list.data?.[0].message).toEqual([newest.data]);
    expect(list.data?.some((row) => row.id === guest2ConversationId)).toBe(false);

    // Realtime: the owner's subscriber (the control) receives the insert, guest 2's does not.
    const ownerReceived: string[] = [];
    const strangerReceived: string[] = [];
    const channels: [SupabaseClient, RealtimeChannel][] = [];
    try {
      channels.push([guest1, await subscribeToInserts(guest1, conversationId, ownerReceived)]);
      channels.push([guest2, await subscribeToInserts(guest2, conversationId, strangerReceived)]);

      // Realtime starts reading changes lazily on the first subscription after a restart, so an
      // insert right after SUBSCRIBED can be missed. Send until the owner's channel is live, slowly
      // enough to stay under 20 messages an hour.
      const send = async (content: string): Promise<string> => {
        const result = await sendGuestMessage(guest1, {
          conversationId,
          clientMessageId: randomUUID(),
          content,
        });
        if (result.status !== "sent") throw new Error(`Not sent: ${content}`);
        return result.id;
      };
      const deadline = Date.now() + REALTIME_WAIT_MS * 2;
      let warm = false;
      while (!warm && Date.now() < deadline) {
        await send("Warm-up");
        warm = await waitFor(() => ownerReceived.length > 0, 2_000);
      }
      expect(warm).toBe(true);

      const liveId = await send("Live");
      expect(await waitFor(() => ownerReceived.includes(liveId), REALTIME_WAIT_MS)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, SILENCE_MS));
      expect(strangerReceived).toEqual([]);
    } finally {
      for (const [client, channel] of channels) {
        await client.removeChannel(channel);
      }
    }
  });

  it("sends a Free tenant's messages to the Inbox and limits them through the API", async () => {
    if (!env || !service) return;
    const free = await createFixtureTenant(service, env, { plan: "free" });
    createdTenants.push(free.tenantId);
    createdUsers.push(free.host.userId);

    const guest = await freshLogin(env, "guest-msg-free");
    expect((await guest.rpc("ensure_guest", { name: null })).error).toBeNull();
    const conversation = await guest.rpc("ensure_conversation", { property_unit_id: free.unitId });
    expect(conversation.error).toBeNull();
    const conversationId = conversation.data?.id as string;
    const send = (content: string) =>
      sendGuestMessage(guest, { conversationId, clientMessageId: randomUUID(), content });

    expect(await send("Is there parking?")).toMatchObject({ status: "sent", toHost: true });
    expect(await send("And a crib?")).toMatchObject({ status: "sent", toHost: true });

    const owner = await signedInClient(env, free.host);
    const inbox = await loadInboxConversations(owner, await loadMemberTenants(owner));
    expect(inbox.map((row) => row.id)).toEqual([conversationId]);
    expect(inbox[0].questions).toHaveLength(1);
    const thread = await loadThreadMessages(owner, conversationId);
    expect(thread.map((message) => message.content)).toEqual(["Is there parking?", "And a crib?"]);

    for (let n = 3; n <= 20; n++) {
      expect((await send(`Message ${n}`)).status).toBe("sent");
    }
    const limited = await send("Message 21");
    expect(limited.status).toBe("limited");
    const seconds = limited.status === "limited" ? limited.retryAfterSeconds : 0;
    expect(seconds).toBeGreaterThan(3000);
    expect(seconds).toBeLessThanOrEqual(3600);

    const direct = await guest.from("message").insert({
      tenant_id: free.tenantId,
      conversation_id: conversationId,
      role: "guest",
      content: "Message 21, straight through the API",
      client_message_id: randomUUID(),
    });
    expect(direct.status).toBe(429);
    expect(direct.error?.code).toBe("PT429");
    // The seconds themselves survive PostgREST, so the app never needs its fallback.
    expect(direct.error?.details).toMatch(/^3[0-6]\d\d$/);
  });
});
