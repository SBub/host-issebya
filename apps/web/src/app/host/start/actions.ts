"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export type ListPropertyState = { error?: string };

const MAX_NAME_LENGTH = 200;

// Creates the caller's one owned tenant (create_tenant) and lands on the dashboard.
export async function listProperty(
  _prev: ListPropertyState,
  formData: FormData,
): Promise<ListPropertyState> {
  const raw = formData.get("name");
  const name = typeof raw === "string" ? raw.trim() : "";
  if (name.length < 1 || name.length > MAX_NAME_LENGTH) {
    return { error: `Enter a business name of 1 to ${MAX_NAME_LENGTH} characters.` };
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("create_tenant", { name });
  if (error) {
    // 23505: this login already owns a tenant.
    return { error: error.code === "23505" ? "already-owner" : error.message };
  }

  revalidatePath("/dashboard");
  redirect("/dashboard");
}
