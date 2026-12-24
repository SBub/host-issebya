import { senderLabel, type Viewer } from "@/lib/chat-thread";
import { plainText } from "@/lib/plain-text";

// The guest's two-pane inbox (/chats): one row per conversation, newest activity first, each with
// an avatar letter, the unit name, the date of the last message and a one-line preview. Pure, so
// it is unit tested without a database.

export const CHATS_EMPTY_TEXT = "No conversations yet";

export const DELETED_UNIT_TEXT = "Unit no longer listed";

const NO_MESSAGES_TEXT = "No messages yet.";

// The conversation list query: each conversation with its last message embedded (the loader
// orders and limits the embedded rows through referencedTable), read under RLS.
export const GUEST_CHAT_SELECT =
  "id, property_unit_id, created_at, message(role, content, created_at)";

export type LastMessage = { role: string; content: string; created_at: string };

export type GuestChatConversation = {
  id: string;
  property_unit_id: string | null;
  created_at: string;
  message: LastMessage[] | null;
};

export type GuestChatUnit = { id: string; name: string; chat_available: boolean };

// One row of a conversation list (ChatList), shared by the guest's /chats and the host inbox.
export type ChatRow = {
  id: string;
  name: string;
  letter: string;
  lastAt: string;
  preview: string;
  badge?: string;
  caption?: string;
};

export type ChatListRow = ChatRow & { unitId: string | null; chatAvailable: boolean };

// "You: ...", "Assistant: ..." or "Host: ..." (for a host "Guest: ..." and "You: ...") on one line;
// the list truncates it visually.
export function previewText(lastMessage: LastMessage | null, viewer: Viewer = "guest"): string {
  if (!lastMessage) return NO_MESSAGES_TEXT;
  const content = plainText(lastMessage.content).replace(/\s+/g, " ").trim();
  return `${senderLabel(lastMessage.role, viewer)}: ${content}`;
}

export function avatarLetter(name: string): string {
  const first = name.trim().charAt(0);
  return first ? first.toUpperCase() : "?";
}

// "20 Dec": the day and the short month, in UTC so it is the same on the server and in tests.
export function listDate(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(iso));
}

export function lastMessageOf(messages: LastMessage[] | null): LastMessage | null {
  let last: LastMessage | null = null;
  for (const message of messages ?? []) {
    if (!last || message.created_at > last.created_at) last = message;
  }
  return last;
}

// Attaches the unit names, picks each conversation's last message and sorts by last activity
// (the last message, else the conversation's creation), newest first, then by id.
export function chatRows(
  conversations: GuestChatConversation[],
  units: ReadonlyMap<string, GuestChatUnit>,
): ChatListRow[] {
  const rows = conversations.map((conversation): ChatListRow => {
    const unit = conversation.property_unit_id
      ? (units.get(conversation.property_unit_id) ?? null)
      : null;
    const last = lastMessageOf(conversation.message);
    const name = unit?.name ?? DELETED_UNIT_TEXT;
    return {
      id: conversation.id,
      unitId: unit?.id ?? null,
      name,
      chatAvailable: unit?.chat_available ?? false,
      lastAt: last?.created_at ?? conversation.created_at,
      preview: previewText(last),
      letter: avatarLetter(name),
    };
  });
  return rows.sort((a, b) => {
    const at = new Date(b.lastAt).getTime() - new Date(a.lastAt).getTime();
    if (at !== 0) return at;
    return a.id.localeCompare(b.id);
  });
}
