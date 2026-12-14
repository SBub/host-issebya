// What the public unit page (/stay/<unitId>) shows in place of the chat.

export const OWN_PROPERTY_TEXT = "This is your property";

// own: the caller is a member of the unit's tenant (hosts never chat on their own units).
// none: chat is not available. thread: the caller's conversation. start: the "Chat with us" form.
export type StayChatView = "own" | "none" | "thread" | "start";

export function stayChatView(input: {
  isOwnUnit: boolean;
  chatAvailable: boolean;
  hasConversation: boolean;
}): StayChatView {
  if (input.isOwnUnit) return "own";
  if (!input.chatAvailable) return "none";
  if (input.hasConversation) return "thread";
  return "start";
}
