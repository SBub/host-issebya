"use server";

import { notifyGuestMessage } from "@/lib/agent-events";
import { sendGuestMessage, type SendMessageResult } from "@/lib/guest-messages";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// Saves a guest message as the logged-in user. The browser makes clientMessageId once and sends
// it again on every retry, so a retry returns the stored message instead of a duplicate. No
// revalidatePath: the thread updates from the result and from Realtime.
// Every sent result, a retry included, notifies the agent with the same event id; Inngest drops the
// duplicate. A message sent on the Free plan (toHost) is already in the host's Inbox and never
// reaches the agent. Only the status, id, time and toHost go back to the browser.
export async function sendMessage(
  conversationId: string,
  clientMessageId: string,
  content: string,
): Promise<SendMessageResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { status: "refused" };
  }
  const outcome = await sendGuestMessage(supabase, { conversationId, clientMessageId, content });
  if (outcome.status !== "sent") {
    return outcome;
  }
  if (!outcome.toHost) {
    await notifyGuestMessage(outcome);
  }
  return {
    status: "sent",
    id: outcome.id,
    createdAt: outcome.createdAt,
    toHost: outcome.toHost,
  };
}

// Marks the assistant and host messages of the guest's own conversation read (issue #52), so the
// outbox skips the "your host answered" email. RLS decides; no revalidatePath (nothing on the page
// changes).
export async function markMessagesRead(conversationId: string): Promise<void> {
  if (!isUuid(conversationId)) {
    return;
  }
  const supabase = await createClient();
  const result = await supabase.rpc("mark_messages_read", { conversation_id: conversationId });
  if (result.error) {
    return failOnDbError(result, "Could not mark messages read");
  }
}
