import { z } from "zod";

// LANDMINE: apps/web/src/lib/agent-events.ts sends this event with the same name and id rule.
// Change both together: a different id breaks the dedupe between the web send and the sweeper.
export const GUEST_MESSAGE_SENT_EVENT = "tenant-agent/guest-message.sent";

export function guestMessageEventId(messageId: string): string {
  return `msg-${messageId}`;
}

// z.guid(): any 8-4-4-4-12 hex id, as Postgres accepts; z.uuid() would also demand an RFC version.
export const guestMessageSentDataSchema = z.object({
  tenant_id: z.guid(),
  conversation_id: z.guid(),
  message_id: z.guid(),
});

export type GuestMessageSentData = z.infer<typeof guestMessageSentDataSchema>;
