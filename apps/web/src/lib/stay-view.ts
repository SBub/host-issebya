// What the public unit page (/stay/<unitId>) shows in place of the chat. The guest's thread
// itself lives on /chats/<conversationId>.

export const OWN_PROPERTY_TEXT = "This is your property";

// Shown under a read-only thread on /chats/<conversationId> (chat off, or the unit was deleted).
export const CHAT_OFF_TEXT = "Chat is not available for this unit right now.";

// own: the caller is a member of the unit's tenant (hosts never chat on their own units).
// none: chat is not available; nothing is shown. start: the "Chat with us" form, for guests
// (with or without a conversation) and logged-out visitors.
export type StayChatView = "own" | "none" | "start";

export function stayChatView(input: { isOwnUnit: boolean; chatAvailable: boolean }): StayChatView {
  if (input.isOwnUnit) return "own";
  if (!input.chatAvailable) return "none";
  return "start";
}

// The stay page's booking card: bookings switched on and not the viewer's own unit. Logged-out
// visitors see it too (the booking page sends them to login).
export function showBookingCard(input: { bookingsEnabled: boolean; isOwnUnit: boolean }): boolean {
  return input.bookingsEnabled && !input.isOwnUnit;
}
