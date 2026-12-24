import type { SupabaseClient } from "@supabase/supabase-js";
import { MESSAGE_COLUMNS, type MessageRow } from "@/lib/chat-thread";
import {
  chatRows,
  GUEST_CHAT_SELECT,
  type ChatListRow,
  type GuestChatConversation,
  type GuestChatUnit,
} from "@/lib/guest-chats";
import { failOnDbError } from "@/lib/supabase/db-failure";

// The guest's conversation list: one query with each conversation's last message embedded
// (PostgREST orders and limits the embedded rows), read under RLS with the guest's own session, so
// no N+1 message reads. The guest_id filter keeps the threads of the caller's own tenant (as a
// host) out. Unit names come through the public get_public_unit RPC, once per distinct unit.
export async function loadGuestChats(
  supabase: SupabaseClient,
  guestId: string,
): Promise<ChatListRow[]> {
  const { data, error, status } = await supabase
    .from("conversation")
    .select(GUEST_CHAT_SELECT)
    .eq("guest_id", guestId)
    .order("created_at", { ascending: false })
    .order("created_at", { referencedTable: "message", ascending: false })
    .order("id", { referencedTable: "message", ascending: false })
    .limit(1, { referencedTable: "message" });
  if (error) {
    return failOnDbError({ status, error }, "Could not load chats");
  }
  const conversations = (data ?? []) as GuestChatConversation[];

  const unitIds = [
    ...new Set(
      conversations
        .map((conversation) => conversation.property_unit_id)
        .filter((id): id is string => id !== null),
    ),
  ];
  const lookups = await Promise.all(
    unitIds.map((unitId) => supabase.rpc("get_public_unit", { unit_id: unitId })),
  );
  const units = new Map<string, GuestChatUnit>();
  for (const result of lookups) {
    if (result.error) {
      return failOnDbError(
        { status: result.status, error: result.error },
        "Could not load the unit",
      );
    }
    const unit = (result.data as GuestChatUnit[] | null)?.[0];
    if (unit) {
      units.set(unit.id, unit);
    }
  }
  return chatRows(conversations, units);
}

// The messages of one conversation, oldest first, for the guest's thread and the host inbox. RLS
// decides; the pages check first that the conversation is the caller's to open.
export async function loadThreadMessages(
  supabase: SupabaseClient,
  conversationId: string,
): Promise<MessageRow[]> {
  const { data, error, status } = await supabase
    .from("message")
    .select(MESSAGE_COLUMNS)
    .eq("conversation_id", conversationId)
    .order("created_at")
    .order("id");
  if (error) {
    return failOnDbError({ status, error }, "Could not load the messages");
  }
  return data ?? [];
}
