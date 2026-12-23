import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import {
  ANALYTICS_CONSENT_COOKIE,
  consentCookieOptions,
  effectiveConsent,
  parseConsent,
  type AnalyticsConsent,
} from "@/lib/analytics-consent";
import type { DbError } from "@/lib/db-errors";

// Reads and writes the analytics choice on the server. Nothing here may break a page, a login or a
// logout: failures are logged with their code only, never through failOnDbError.

export type AnalyticsState = {
  consent: AnalyticsConsent | null;
  userId: string | null;
  // False when the stored choice could not be read: do not ask for one that may already exist.
  askable: boolean;
};

function logFailure(what: string, error: unknown): void {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(`[analytics] ${what}`, { code: typeof code === "string" ? code : "unknown" });
}

async function currentUserId(supabase: SupabaseClient): Promise<string | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

async function readProfileConsent(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ consent: AnalyticsConsent | null; error: DbError | null }> {
  const { data, error } = await supabase
    .from("user_profile")
    .select("analytics_consent")
    .eq("user_id", userId)
    .maybeSingle();
  return { consent: parseConsent(data?.analytics_consent), error };
}

async function readCookieConsent(): Promise<AnalyticsConsent | null> {
  return parseConsent((await cookies()).get(ANALYTICS_CONSENT_COOKIE)?.value);
}

export async function writeConsentCookie(consent: AnalyticsConsent): Promise<void> {
  (await cookies()).set(ANALYTICS_CONSENT_COOKIE, consent, consentCookieOptions());
}

export async function loadAnalyticsState(supabase: SupabaseClient): Promise<AnalyticsState> {
  const cookie = await readCookieConsent();
  const userId = await currentUserId(supabase);
  if (!userId) {
    return { consent: cookie, userId: null, askable: true };
  }
  const profile = await readProfileConsent(supabase, userId);
  if (profile.error) {
    logFailure("could not read the stored choice", profile.error);
    return { consent: null, userId, askable: false };
  }
  return { consent: effectiveConsent(profile.consent, cookie), userId, askable: true };
}

// Stores the caller's own choice; false (and logged) when the database refused it.
export async function saveProfileConsent(
  supabase: SupabaseClient,
  consent: AnalyticsConsent,
): Promise<boolean> {
  const { error } = await supabase.rpc("set_analytics_consent", { consent });
  if (error) {
    logFailure("could not save the choice", error);
    return false;
  }
  return true;
}

// Right after a login: the profile's choice is copied to this browser; without one, the choice made
// before the login is saved to the profile. Never throws, so it can never block a login.
export async function syncConsentAtLogin(supabase: SupabaseClient): Promise<void> {
  try {
    const userId = await currentUserId(supabase);
    if (!userId) {
      return;
    }
    const profile = await readProfileConsent(supabase, userId);
    if (profile.error) {
      logFailure("could not read the stored choice at login", profile.error);
      return;
    }
    if (profile.consent) {
      await writeConsentCookie(profile.consent);
      return;
    }
    const cookie = await readCookieConsent();
    if (cookie) {
      await saveProfileConsent(supabase, cookie);
    }
  } catch (error) {
    logFailure("could not sync the choice at login", error);
  }
}

// At sign-out, so the next person on a shared device is asked again. Never throws.
export async function clearConsentCookie(): Promise<void> {
  try {
    (await cookies()).delete(ANALYTICS_CONSENT_COOKIE);
  } catch (error) {
    logFailure("could not clear the choice at sign-out", error);
  }
}
