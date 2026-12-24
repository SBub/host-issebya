import { Inngest } from "inngest";

// LANDMINE: apps/guest-communication-agent/src/tenant-agent/events.ts receives this event and its
// sweeper re-sends it with the same name and id rule. Change both together: a different id breaks
// the dedupe between this send and the sweeper.
export const GUEST_MESSAGE_SENT_EVENT = "tenant-agent/guest-message.sent";

function guestMessageEventId(messageId: string): string {
  return `msg-${messageId}`;
}

export type GuestMessageEvent = {
  id: string;
  name: typeof GUEST_MESSAGE_SENT_EVENT;
  data: { tenant_id: string; conversation_id: string; message_id: string };
};

type StoredGuestMessage = { id: string; tenantId: string; conversationId: string };

// Built at call time so env is read per call (INNGEST_EVENT_KEY in production, INNGEST_DEV=1
// locally) and `next build` passes without env.
async function defaultSend(event: GuestMessageEvent): Promise<unknown> {
  return new Inngest({ id: "host-issebya-web" }).send(event);
}

// Tells the agent a guest message is stored. tenant_id comes from the stored row, never from the
// browser. A failed send is logged with ids only and swallowed: the message is already stored and
// the agent's sweeper re-sends its event within a few minutes.
export async function notifyGuestMessage(
  message: StoredGuestMessage,
  send: (event: GuestMessageEvent) => Promise<unknown> = defaultSend,
): Promise<void> {
  const event: GuestMessageEvent = {
    id: guestMessageEventId(message.id),
    name: GUEST_MESSAGE_SENT_EVENT,
    data: {
      tenant_id: message.tenantId,
      conversation_id: message.conversationId,
      message_id: message.id,
    },
  };
  try {
    await send(event);
  } catch (err) {
    console.error("[agent-events] could not send the guest message event", {
      message_id: message.id,
      conversation_id: message.conversationId,
      error: err instanceof Error ? err.name : "unknown",
    });
  }
}
