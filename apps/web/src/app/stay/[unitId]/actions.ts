"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { notifyGuestMessage } from "@/lib/agent-events";
import { sendGuestMessage, type SendMessageResult } from "@/lib/guest-messages";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// Only the unit id leaves the browser; the database decides tenant and property.
export async function startChat(unitId: string): Promise<void> {
  if (!isUuid(unitId)) {
    notFound();
  }
  const stayPath = `/stay/${unitId}`;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(stayPath)}`);
  }

  const guest = await supabase.rpc("ensure_guest", { name: null });
  if (guest.error) {
    return failOnDbError(guest, "Could not create the guest profile");
  }
  const conversation = await supabase.rpc("ensure_conversation", { property_unit_id: unitId });
  if (conversation.error?.code === "42501") {
    // Chat is not available for the unit, or the caller is a member of its tenant: the page
    // reads the unit again and shows no chat or "This is your property".
    redirect(stayPath);
  }
  if (conversation.error) {
    return failOnDbError(conversation, "Could not open the conversation");
  }

  revalidatePath(stayPath);
  redirect(stayPath);
}

// Saves a guest message as the logged-in user. The browser makes clientMessageId once and sends
// it again on every retry, so a retry returns the stored message instead of a duplicate. No
// revalidatePath: the thread updates from the result and from Realtime.
// Every sent result, a retry included, notifies the agent with the same event id; Inngest drops the
// duplicate. Only the status, id and time go back to the browser.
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
  await notifyGuestMessage(outcome);
  return { status: "sent", id: outcome.id, createdAt: outcome.createdAt };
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
