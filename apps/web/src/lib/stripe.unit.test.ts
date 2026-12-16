import { afterEach, describe, expect, it, vi } from "vitest";
import { isTestModeKey, stripeClient, stripeEnv } from "@/lib/stripe";

describe("stripeClient", () => {
  it("accepts only test mode keys", () => {
    expect(isTestModeKey("sk_test_abc")).toBe(true);
    expect(isTestModeKey("rk_test_abc")).toBe(true);
    expect(isTestModeKey("sk_live_abc")).toBe(false);
    expect(() => stripeClient("sk_live_abc")).toThrow(/test mode/);
  });
});

describe("stripeEnv", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("names a missing variable", () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    expect(() => stripeEnv()).toThrow(/STRIPE_SECRET_KEY/);
  });

  it("reads the variables at call time and trims the base URL", () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_abc");
    vi.stubEnv("STRIPE_PRICE_PRO", "price_abc");
    vi.stubEnv("WEB_APP_URL", "http://localhost:3011/");
    expect(stripeEnv()).toEqual({
      secretKey: "sk_test_abc",
      pricePro: "price_abc",
      appUrl: "http://localhost:3011",
    });
  });
});
