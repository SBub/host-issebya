import { afterEach, describe, expect, it, vi } from "vitest";
import { consentCookieOptions, effectiveConsent, parseConsent } from "@/lib/analytics-consent";

describe("parseConsent", () => {
  it("knows only the two stored values", () => {
    expect(parseConsent("granted")).toBe("granted");
    expect(parseConsent("denied")).toBe("denied");
    for (const value of [undefined, null, "", "yes", "GRANTED", true, 1, {}]) {
      expect(parseConsent(value)).toBeNull();
    }
  });
});

describe("effectiveConsent", () => {
  it("prefers the profile, then the cookie", () => {
    expect(effectiveConsent("denied", "granted")).toBe("denied");
    expect(effectiveConsent("granted", "denied")).toBe("granted");
    expect(effectiveConsent(null, "granted")).toBe("granted");
    expect(effectiveConsent(null, null)).toBeNull();
  });
});

describe("consentCookieOptions", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is a first-party, server-only cookie for 180 days, secure in production", () => {
    expect(consentCookieOptions()).toEqual({
      path: "/",
      sameSite: "lax",
      httpOnly: true,
      secure: false,
      maxAge: 15_552_000,
    });
    vi.stubEnv("NODE_ENV", "production");
    expect(consentCookieOptions().secure).toBe(true);
  });
});
