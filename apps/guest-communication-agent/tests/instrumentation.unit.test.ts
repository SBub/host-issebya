import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { register } from "@/instrumentation";

const EMAIL_VARS = ["EMAIL_PROVIDER", "RESEND_API_KEY", "EMAIL_FROM", "WEB_APP_URL"] as const;

function stubResend(): void {
  vi.stubEnv("EMAIL_PROVIDER", "resend");
  vi.stubEnv("RESEND_API_KEY", "re_secret");
  vi.stubEnv("EMAIL_FROM", "a@b");
  vi.stubEnv("WEB_APP_URL", "https://x");
}

describe("register", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
    for (const name of EMAIL_VARS) {
      vi.stubEnv(name, "");
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("boots production with only the email config", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    stubResend();
    await expect(register()).resolves.toBeUndefined();
  });

  it("refuses to boot production without an email provider", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    stubResend();
    vi.stubEnv("EMAIL_PROVIDER", "");
    await expect(register()).rejects.toThrow(/EMAIL_PROVIDER must be resend in production/);
  });

  it("checks nothing on the edge runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await expect(register()).resolves.toBeUndefined();
  });
});
