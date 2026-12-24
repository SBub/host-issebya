"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { MESSAGE_COLUMNS, type MessageRow } from "@/lib/chat-thread";
import { RATE_LIMIT_CODE, retryAfterSeconds } from "@/lib/rate-limit";
import { chatPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// Only the unit id leaves the browser; the database decides tenant and property. On success the
// guest lands on the conversation in their inbox (/chats/<conversationId>).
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
  if (conversation.error?.code === "42501" || conversation.error?.code === RATE_LIMIT_CODE) {
    // Chat is not available for the unit, or the caller is a member of its tenant: the page
    // reads the unit again and shows no chat or "This is your property". Too many new chats: the
    // page's chat panel tells the guest when to try again.
    redirect(stayPath);
  }
  if (conversation.error) {
    return failOnDbError(conversation, "Could not open the conversation");
  }

  const { id } = conversation.data as { id: string };
  revalidatePath("/chats", "layout");
  redirect(chatPath(id));
}

export type StayChatResult =
  | { kind: "login"; href: string }
  | { kind: "unavailable" }
  | { kind: "limited"; retryAfterSeconds: number }
  | { kind: "open"; conversationId: string; messages: MessageRow[] };

// The listing's chat panel: the same get-or-create as startChat, but the guest stays on the page.
// Returns the conversation and its messages (read under RLS) for the panel to show.
export async function openStayChat(unitId: string): Promise<StayChatResult> {
  if (!isUuid(unitId)) {
    notFound();
  }
  const stayPath = `/stay/${unitId}`;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { kind: "login", href: `/login?next=${encodeURIComponent(stayPath)}` };
  }

  const guest = await supabase.rpc("ensure_guest", { name: null });
  if (guest.error) {
    return failOnDbError(guest, "Could not create the guest profile");
  }
  const conversation = await supabase.rpc("ensure_conversation", { property_unit_id: unitId });
  if (conversation.error?.code === "42501") {
    return { kind: "unavailable" };
  }
  if (conversation.error?.code === RATE_LIMIT_CODE) {
    return { kind: "limited", retryAfterSeconds: retryAfterSeconds(conversation.error) };
  }
  if (conversation.error) {
    return failOnDbError(conversation, "Could not open the conversation");
  }
  const { id } = conversation.data as { id: string };

  const messages = await supabase
    .from("message")
    .select(MESSAGE_COLUMNS)
    .eq("conversation_id", id)
    .order("created_at")
    .order("id");
  if (messages.error) {
    return failOnDbError(messages, "Could not load the messages");
  }
  revalidatePath("/chats", "layout");
  return { kind: "open", conversationId: id, messages: messages.data ?? [] };
}
