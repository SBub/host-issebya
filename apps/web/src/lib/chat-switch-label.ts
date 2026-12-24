// What a unit's guest messages switch does on the tenant's plan: on Free the host answers in the
// Inbox, on every other plan the AI assistant answers first.
export function chatSwitchLabel(plan: string): string {
  return plan === "free" ? "Guest messages (you answer in your Inbox)" : "AI assistant";
}
