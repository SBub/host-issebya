import { describe, expect, it } from "vitest";
import { KNOWN_PLANS, activeSubscriptionWarning, parseSetPlanArgs } from "./admin-set-plan-args";
import { isLocalUrl } from "./local-supabase-env";

const TENANT = "5eed0000-0000-4000-8000-000000000001";

describe("parseSetPlanArgs", () => {
  it("parses --tenant and --plan in either order", () => {
    expect(parseSetPlanArgs(["--tenant", TENANT, "--plan", "pro"])).toEqual({
      tenant: TENANT,
      plan: "pro",
    });
    expect(parseSetPlanArgs(["--plan", "free", "--tenant", TENANT])).toEqual({
      tenant: TENANT,
      plan: "free",
    });
  });

  it("knows exactly the free and pro plans", () => {
    expect([...KNOWN_PLANS]).toEqual(["free", "pro"]);
  });

  it.each([
    [[]],
    [["--tenant", TENANT]],
    [["--plan", "pro"]],
    [["--tenant", TENANT, "--plan", "enterprise"]],
    [["--tenant", "not-a-uuid", "--plan", "pro"]],
    [["--tenant", TENANT, "--plan"]],
    [["--tenant", TENANT, "--plan", "pro", "--extra"]],
  ])("refuses %j", (argv) => {
    expect(() => parseSetPlanArgs(argv)).toThrow(/usage: yarn workspace web admin:set-plan/);
  });
});

describe("isLocalUrl", () => {
  it.each(["http://127.0.0.1:54531", "http://localhost:54531"])("accepts %s", (url) => {
    expect(isLocalUrl(url)).toBe(true);
  });

  it.each([
    "https://abc.supabase.co",
    "http://127.0.0.1.evil.com",
    "http://localhost.evil.com:54531",
    "not a url",
    "",
  ])("refuses %j", (url) => {
    expect(isLocalUrl(url)).toBe(false);
  });
});

describe("activeSubscriptionWarning", () => {
  it("warns when the subscription grants pro", () => {
    for (const status of ["active", "trialing", "past_due"]) {
      expect(activeSubscriptionWarning({ status, stripe_subscription_id: "sub_1" })).toBe(
        `warning: tenant has an active Stripe subscription sub_1 (${status}); the next billing webhook will overwrite this plan`,
      );
    }
  });

  it("stays quiet without a subscription or when it ended", () => {
    expect(activeSubscriptionWarning(null)).toBeNull();
    expect(
      activeSubscriptionWarning({ status: "canceled", stripe_subscription_id: "sub_1" }),
    ).toBeNull();
  });
});
