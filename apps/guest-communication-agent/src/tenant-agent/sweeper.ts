import { inngest } from "@/lib/inngest";
import { ReplayMiddleware, runWhenDue, scheduledTriggers } from "@/lib/scheduled";
import { createAdminClient } from "@/lib/supabase";
import {
  GUEST_MESSAGE_SENT_EVENT,
  type GuestMessageSentData,
  guestMessageEventId,
} from "@/tenant-agent/events";

// Dual write repair (docs/design/multi-tenant.md D3): a guest message is stored before its event
// is sent, so a lost send leaves it unanswered. Every 10 minutes this re-sends the event of each
// unanswered newest guest message with the same id; Inngest drops the ones that already arrived.

export interface GuestMessageEvent {
  id: string;
  name: typeof GUEST_MESSAGE_SENT_EVENT;
  data: GuestMessageSentData;
}

// msg-<message_id> is the original send's id on purpose: a failed run never needs a re-send
// (guest-reply's onFailure writes a fallback reply), and unanswered_guest_messages looks back only
// 1 hour, so Inngest's 24 hour dedupe window cannot hide a message that still needs an answer.
function toGuestMessageEvent(row: GuestMessageSentData): GuestMessageEvent {
  return {
    id: guestMessageEventId(row.message_id),
    name: GUEST_MESSAGE_SENT_EVENT,
    data: {
      tenant_id: row.tenant_id,
      conversation_id: row.conversation_id,
      message_id: row.message_id,
    },
  };
}

export async function sweepUnansweredMessages({
  findUnanswered,
  send,
}: {
  findUnanswered: () => Promise<GuestMessageSentData[]>;
  send: (events: GuestMessageEvent[]) => Promise<unknown>;
}): Promise<number> {
  const rows = await findUnanswered();
  if (rows.length === 0) {
    return 0;
  }
  await send(rows.map(toGuestMessageEvent));
  return rows.length;
}

// Service role in src/tenant-agent/ is for id-level reads only (this one, and kb_document_tenant and
// stale_kb_documents for embeddings): the function returns ids only and is executable
// by service_role alone; every read of message content goes through the agent token.
async function findUnansweredMessages(maxRows?: number): Promise<GuestMessageSentData[]> {
  const { data, error } = await createAdminClient().rpc(
    "unanswered_guest_messages",
    maxRows === undefined ? {} : { max_rows: maxRows },
  );
  if (error) {
    throw new Error(`[tenant-agent] unanswered_guest_messages failed: ${error.message}`);
  }
  return (data ?? []) as GuestMessageSentData[];
}

export const guestReplySweeperFunction = inngest.createFunction(
  {
    id: "guest-reply-sweeper",
    triggers: scheduledTriggers("guest-reply-sweeper", "*/10 * * * *"),
    middleware: [ReplayMiddleware],
  },
  async ({ step, isReplay }) =>
    runWhenDue({
      isReplay,
      isDue: async () => (await findUnansweredMessages(1)).length > 0,
      idle: { resent: 0 },
      work: async () => {
        const resent = await sweepUnansweredMessages({
          findUnanswered: () => step.run("find-unanswered", () => findUnansweredMessages()),
          send: (events) => step.sendEvent("resend-guest-messages", events),
        });
        return { resent };
      },
    }),
);
