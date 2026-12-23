"use server";

import { revalidatePath } from "next/cache";
import { parseConsent, type AnalyticsConsent } from "@/lib/analytics-consent";
import { saveProfileConsent, writeConsentCookie } from "@/lib/analytics-consent-store";
import { createClient } from "@/lib/supabase/server";

export type ConsentResult = { status: "saved" } | { status: "error" };

// Stores the visitor's analytics choice: on the profile of a signed-in user first, then in the
// cookie, so the two never disagree. The layout renders again without the banner.
export async function setAnalyticsConsent(choice: AnalyticsConsent): Promise<ConsentResult> {
  // The argument comes from the browser, so its type is only a promise.
  const consent = parseConsent(choice);
  if (!consent) {
    return { status: "error" };
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user && !(await saveProfileConsent(supabase, consent))) {
    return { status: "error" };
  }
  await writeConsentCookie(consent);
  revalidatePath("/", "layout");
  return { status: "saved" };
}
