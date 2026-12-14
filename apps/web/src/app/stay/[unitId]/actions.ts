"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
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
    throw new Error(`Could not create the guest profile: ${guest.error.message}`);
  }
  const conversation = await supabase.rpc("ensure_conversation", { property_unit_id: unitId });
  if (
    conversation.error?.code === "42501" &&
    conversation.error.message === "chat is not available for this unit"
  ) {
    // The host turned chat off or the plan lost it: the page shows no chat.
    redirect(stayPath);
  }
  if (
    conversation.error?.code === "42501" &&
    conversation.error.message === "a host cannot chat on their own property"
  ) {
    // The caller is a member of the unit's tenant: the page shows "This is your property".
    redirect(stayPath);
  }
  if (conversation.error) {
    throw new Error(`Could not open the conversation: ${conversation.error.message}`);
  }

  revalidatePath(stayPath);
  redirect(stayPath);
}
