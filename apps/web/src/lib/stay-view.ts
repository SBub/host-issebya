// What the public unit page (/stay/<unitId>) shows in place of the chat.

export const OWN_PROPERTY_TEXT = "This is your property";

export const CHAT_OFF_TEXT = "Chat is not available for this unit right now.";

// own: the caller is a member of the unit's tenant (hosts never chat on their own units).
// history: chat is not available, but the caller has a conversation: past messages, read-only.
// none: chat is not available and there is no conversation. thread: the caller's conversation
// with the message box. start: the "Chat with us" form.
export type StayChatView = "own" | "history" | "none" | "thread" | "start";

export function stayChatView(input: {
  isOwnUnit: boolean;
  chatAvailable: boolean;
  hasConversation: boolean;
}): StayChatView {
  if (input.isOwnUnit) return "own";
  if (!input.chatAvailable) return input.hasConversation ? "history" : "none";
  if (input.hasConversation) return "thread";
  return "start";
}
