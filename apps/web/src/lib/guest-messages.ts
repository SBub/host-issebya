import type { SupabaseClient } from "@supabase/supabase-js";
import { GUEST_MESSAGE_MAX_LENGTH } from "@/lib/guest-message-limits";
import { RATE_LIMIT_CODE, retryAfterSeconds } from "@/lib/rate-limit";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { isUuid } from "@/lib/uuid";

// What the browser gets back from the server action.
export type SendMessageResult =
  // toHost: sent on the Free plan, so it went to the host's Inbox and no assistant answers.
  | { status: "sent"; id: string; createdAt: string; toHost: boolean }
  // Too many messages in the last hour: nothing was stored.
  | { status: "limited"; retryAfterSeconds: number }
  | { status: "refused" };

// What the server action gets: the stored row's ids too, for the agent event. tenantId never goes
// back to the browser.
export type SaveMessageOutcome =
  | {
      status: "sent";
      id: string;
      createdAt: string;
      toHost: boolean;
      tenantId: string;
      conversationId: string;
    }
  | { status: "limited"; retryAfterSeconds: number }
  | { status: "refused" };

type StoredMessage = {
  id: string;
  created_at: string;
  to_host: boolean;
  tenant_id: string;
  conversation_id: string;
};

type SendMessageInput = { conversationId: string; clientMessageId: string; content: string };

// Saves a message once per (conversationId, clientMessageId) through the given function, as the user
// of the given client. Only the ids and the content leave the app; the database derives tenant_id
// from the conversation. A refusal (42501 or bad input) and the rate limit (PT429) are results, not a
// crash; an auth error signs the user out (failOnDbError); any other database error throws.
async function saveMessage(
  supabase: SupabaseClient,
  rpc: "send_guest_message" | "send_host_message",
  input: SendMessageInput,
): Promise<SaveMessageOutcome> {
  const content = input.content.trim();
  if (
    !isUuid(input.conversationId) ||
    !isUuid(input.clientMessageId) ||
    content.length === 0 ||
    content.length > GUEST_MESSAGE_MAX_LENGTH
  ) {
    return { status: "refused" };
  }

  const { data, error, status } = await supabase.rpc(rpc, {
    conversation_id: input.conversationId,
    client_message_id: input.clientMessageId,
    content,
  });
  if (error?.code === "42501") {
    return { status: "refused" };
  }
  if (error?.code === RATE_LIMIT_CODE) {
    return { status: "limited", retryAfterSeconds: retryAfterSeconds(error) };
  }
  if (error) {
    return failOnDbError({ status, error }, "Could not send the message");
  }
  const row = data as StoredMessage | null;
  if (!row?.id) {
    return { status: "refused" };
  }
  return {
    status: "sent",
    id: row.id,
    createdAt: row.created_at,
    toHost: row.to_host,
    tenantId: row.tenant_id,
    conversationId: row.conversation_id,
  };
}

export async function sendGuestMessage(
  supabase: SupabaseClient,
  input: SendMessageInput,
): Promise<SaveMessageOutcome> {
  return saveMessage(supabase, "send_guest_message", input);
}

// A host's message that answers no question (issue #299).
export async function sendHostMessage(
  supabase: SupabaseClient,
  input: SendMessageInput,
): Promise<SaveMessageOutcome> {
  return saveMessage(supabase, "send_host_message", input);
}
