import type { SupabaseClient } from "@supabase/supabase-js";
import { GUEST_MESSAGE_MAX_LENGTH } from "@/lib/guest-message-limits";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { isUuid } from "@/lib/uuid";

// What the browser gets back from the server action.
export type SendMessageResult =
  { status: "sent"; id: string; createdAt: string } | { status: "refused" };

// What the server action gets: the stored row's ids too, for the agent event. tenantId never goes
// back to the browser.
export type SendGuestMessageOutcome =
  | { status: "sent"; id: string; createdAt: string; tenantId: string; conversationId: string }
  | { status: "refused" };

type StoredMessage = { id: string; created_at: string; tenant_id: string; conversation_id: string };

// Saves a guest message once per (conversationId, clientMessageId) through send_guest_message,
// as the user of the given client. Only the ids and the content leave the app; the database
// derives tenant_id from the conversation. A refusal (42501 or bad input) is a result, not a
// crash; an auth error signs the user out (failOnDbError); any other database error throws.
export async function sendGuestMessage(
  supabase: SupabaseClient,
  input: { conversationId: string; clientMessageId: string; content: string },
): Promise<SendGuestMessageOutcome> {
  const content = input.content.trim();
  if (
    !isUuid(input.conversationId) ||
    !isUuid(input.clientMessageId) ||
    content.length === 0 ||
    content.length > GUEST_MESSAGE_MAX_LENGTH
  ) {
    return { status: "refused" };
  }

  const { data, error, status } = await supabase.rpc("send_guest_message", {
    conversation_id: input.conversationId,
    client_message_id: input.clientMessageId,
    content,
  });
  if (error?.code === "42501") {
    return { status: "refused" };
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
    tenantId: row.tenant_id,
    conversationId: row.conversation_id,
  };
}

// The tenant name that labels host messages in a guest's thread (conversation_host_name answers
// only the thread's guest or a member of its tenant; null otherwise).
export async function loadConversationHostName(
  supabase: SupabaseClient,
  conversationId: string,
): Promise<string | null> {
  const { data, error, status } = await supabase.rpc("conversation_host_name", {
    conversation_id: conversationId,
  });
  if (error) {
    return failOnDbError({ status, error }, "Could not load the host name");
  }
  return (data as string | null) ?? null;
}
