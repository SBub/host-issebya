// Whether the end-to-end suite and its cleanup may use Stripe: only with a test mode secret key. A
// live key stops the command. No message ever contains any part of the key.

export type StripeDecision = { run: true; key: string } | { run: false; reason: string };

export function decideStripeKey(key: string | undefined): StripeDecision {
  if (key?.startsWith("sk_live_") || key?.startsWith("rk_live_")) {
    throw new Error("refusing a live Stripe key: STRIPE_SECRET_KEY must start with sk_test_");
  }
  if (!key) {
    return { run: false, reason: "STRIPE_SECRET_KEY is not set" };
  }
  if (!key.startsWith("sk_test_")) {
    return { run: false, reason: "STRIPE_SECRET_KEY does not start with sk_test_" };
  }
  return { run: true, key };
}

// The same for the `@stripe` flows. The key is judged first, so a live one is refused for a local app
// too. A local app never runs them: the suite starts it without Stripe (e2e/support/web-server-env.ts),
// and Stripe could not reach its webhook.
export function decideStripeFlows(key: string | undefined, local: boolean): StripeDecision {
  const decision = decideStripeKey(key);
  if (decision.run && local) {
    return { run: false, reason: "the suite starts the local app without Stripe" };
  }
  return decision;
}
