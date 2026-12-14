"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// Turns the AI chat on or off for one unit. Only the unit id leaves the browser; RLS lets owners
// and staff of the unit's tenant change it and nobody else.
export async function setChatEnabled(unitId: string, enabled: boolean): Promise<void> {
  if (!isUuid(unitId)) {
    notFound();
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("property_unit")
    .update({ chat_enabled: enabled })
    .eq("id", unitId);
  if (error) {
    throw new Error(`Could not change the chat setting: ${error.message}`);
  }
  revalidatePath("/dashboard");
}
