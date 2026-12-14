import type { SupabaseClient } from "@supabase/supabase-js";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { isUuid } from "@/lib/uuid";

// The guest content CHECK on public.message (1 to 4000 characters).
export const GUEST_MESSAGE_MAX_LENGTH = 4000;

export type SendMessageResult =
  { status: "sent"; id: string; createdAt: string } | { status: "refused" };

type StoredMessage = { id: string; created_at: string };

// Saves a guest message once per (conversationId, clientMessageId) through send_guest_message,
// as the user of the given client. Only the ids and the content leave the app; the database
// derives tenant_id from the conversation. A refusal (42501 or bad input) is a result, not a
// crash; an auth error signs the user out (failOnDbError); any other database error throws.
export async function sendGuestMessage(
  supabase: SupabaseClient,
  input: { conversationId: string; clientMessageId: string; content: string },
): Promise<SendMessageResult> {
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
  return { status: "sent", id: row.id, createdAt: row.created_at };
}
