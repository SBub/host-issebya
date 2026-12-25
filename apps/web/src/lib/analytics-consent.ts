// The analytics choice (issue #270): pure rules shared by the server and the tests. The choice of
// this browser is in a first-party cookie; a login's choice is in public.user_profile.

export type AnalyticsConsent = "granted" | "denied";

// What the visitor reads about their choice, on /privacy and after saving it.
export const CONSENT_TEXT: Record<AnalyticsConsent, string> = {
  granted: "You accepted analytics.",
  denied: "You declined analytics.",
};

export const ANALYTICS_CONSENT_COOKIE = "analytics_consent";

const MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

// Anything but the two stored values means "no choice yet".
export function parseConsent(value: unknown): AnalyticsConsent | null {
  return value === "granted" || value === "denied" ? value : null;
}

// The login's own choice wins over whatever this browser holds.
export function effectiveConsent(
  profile: AnalyticsConsent | null,
  cookie: AnalyticsConsent | null,
): AnalyticsConsent | null {
  return profile ?? cookie;
}

export function consentCookieOptions() {
  return {
    path: "/",
    sameSite: "lax",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    maxAge: MAX_AGE_SECONDS,
  } as const;
}
