"use server";

import { redirect } from "next/navigation";
import { clearConsentCookie } from "@/lib/analytics-consent-store";
import { createClient } from "@/lib/supabase/server";

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  await clearConsentCookie();
  redirect("/login");
}
