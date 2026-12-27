import { describe, expect, it } from "vitest";
import { decideStripeFlows, decideStripeKey } from "./e2e-stripe-key";

const REMOTE = false;
const LOCAL = true;

describe("the Stripe key guard", () => {
  it.each(["sk_live_x", "rk_live_x"])("refuses %s everywhere, without showing it", (key) => {
    for (const decide of [
      () => decideStripeKey(key),
      () => decideStripeFlows(key, REMOTE),
      () => decideStripeFlows(key, LOCAL),
    ]) {
      expect(decide).toThrow("refusing a live Stripe key");
      expect(decide).not.toThrow(key);
    }
  });

  it.each([undefined, ""])("skips when the key is %j", (key) => {
    const skipped = { run: false, reason: "STRIPE_SECRET_KEY is not set" };
    expect(decideStripeKey(key)).toEqual(skipped);
    expect(decideStripeFlows(key, REMOTE)).toEqual(skipped);
    expect(decideStripeFlows(key, LOCAL)).toEqual(skipped);
  });

  it.each(["rk_test_x", "whsec_x"])("skips the other kind of key %s", (key) => {
    const skipped = { run: false, reason: "STRIPE_SECRET_KEY does not start with sk_test_" };
    expect(decideStripeKey(key)).toEqual(skipped);
    expect(decideStripeFlows(key, REMOTE)).toEqual(skipped);
  });

  it("runs with a test key on a remote target only", () => {
    expect(decideStripeKey("sk_test_x")).toEqual({ run: true, key: "sk_test_x" });
    expect(decideStripeFlows("sk_test_x", REMOTE)).toEqual({ run: true, key: "sk_test_x" });
    expect(decideStripeFlows("sk_test_x", LOCAL)).toEqual({
      run: false,
      reason: "the suite starts the local app without Stripe",
    });
  });
});
