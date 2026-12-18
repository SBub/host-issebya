import Stripe from "stripe";

// Test mode only until production payouts are set up (issue #161): a live key is refused.
export function isTestModeKey(key: string): boolean {
  return key.startsWith("sk_test_") || key.startsWith("rk_test_");
}

// Read at call time; the error never includes the key.
export function agentStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error(
      "STRIPE_SECRET_KEY is not set (see apps/guest-communication-agent/.env.example)",
    );
  }
  if (!isTestModeKey(key)) {
    throw new Error("STRIPE_SECRET_KEY must be a test mode key (sk_test_ or rk_test_)");
  }
  return new Stripe(key);
}
