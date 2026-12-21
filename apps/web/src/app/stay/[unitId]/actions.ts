"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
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
  if (conversation.error?.code === "42501") {
    // Chat is not available for the unit, or the caller is a member of its tenant: the page
    // reads the unit again and shows no chat or "This is your property".
    redirect(stayPath);
  }
  if (conversation.error) {
    return failOnDbError(conversation, "Could not open the conversation");
  }

  const { id } = conversation.data as { id: string };
  revalidatePath("/chats", "layout");
  redirect(chatPath(id));
}
