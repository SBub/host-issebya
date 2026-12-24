import { afterEach, describe, expect, it, vi } from "vitest";
import { agentStripe, isTestModeKey } from "@/stripe/client";

describe("agentStripe", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("accepts test mode keys", () => {
    expect(isTestModeKey("sk_test_abc")).toBe(true);
    expect(isTestModeKey("rk_test_abc")).toBe(true);
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_abc");
    expect(agentStripe()).toBeTruthy();
    vi.stubEnv("STRIPE_SECRET_KEY", "rk_test_abc");
    expect(agentStripe()).toBeTruthy();
  });

  it("refuses live, empty and missing keys without naming the key", () => {
    for (const key of ["sk_live_secretvalue", "rk_live_secretvalue"]) {
      vi.stubEnv("STRIPE_SECRET_KEY", key);
      expect(() => agentStripe()).toThrow(/test mode/);
      try {
        agentStripe();
      } catch (err) {
        expect((err as Error).message).not.toContain("secretvalue");
      }
    }
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    expect(() => agentStripe()).toThrow(/not set/);
    vi.stubEnv("STRIPE_SECRET_KEY", undefined);
    expect(() => agentStripe()).toThrow(/not set/);
  });
});
