import Stripe from "stripe";

// Read at call time, never at module top level, so `next build` without env does not throw.
// Connect onboarding needs only these two; billing adds the pro price (stripeEnv).
export function stripeKeyEnv(): { secretKey: string; appUrl: string } {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  const appUrl = process.env.WEB_APP_URL;
  if (!secretKey) {
    throw new Error("STRIPE_SECRET_KEY is not set (see apps/web/.env.example)");
  }
  if (!appUrl) {
    throw new Error("WEB_APP_URL is not set (see apps/web/.env.example)");
  }
  return { secretKey, appUrl: appUrl.replace(/\/+$/, "") };
}

export function stripeEnv(): { secretKey: string; pricePro: string; appUrl: string } {
  const { secretKey, appUrl } = stripeKeyEnv();
  const pricePro = process.env.STRIPE_PRICE_PRO;
  if (!pricePro) {
    throw new Error("STRIPE_PRICE_PRO is not set (see apps/web/.env.example)");
  }
  return { secretKey, pricePro, appUrl };
}

// Test mode only until production billing is set up (issue #60): a live key is refused.
export function isTestModeKey(key: string): boolean {
  return key.startsWith("sk_test_") || key.startsWith("rk_test_");
}

export function stripeClient(secretKey: string): Stripe {
  if (!isTestModeKey(secretKey)) {
    throw new Error("STRIPE_SECRET_KEY must be a test mode key (sk_test_ or rk_test_)");
  }
  return new Stripe(secretKey);
}
