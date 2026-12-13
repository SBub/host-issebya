"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export async function createTenant(formData: FormData): Promise<void> {
  const raw = formData.get("name");
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) {
    return;
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("create_tenant", { name });
  if (error) {
    throw new Error(`Could not create the tenant: ${error.message}`);
  }
  revalidatePath("/dashboard");
}

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
