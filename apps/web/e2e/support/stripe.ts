import { expect, test, type Page } from "@playwright/test";
import Stripe from "stripe";
import { E2E_ACCOUNT_METADATA_KEY } from "../../scripts/e2e-cleanup-stripe";
import { decideStripeFlows } from "../../scripts/e2e-stripe-key";
import { loadTarget } from "./target";

// Helpers of the `@stripe` flows. They use the real Stripe API in test mode, on a remote target only.

const CLOCK_SKEW_MS = 60_000;

async function decideFlows() {
  const { local } = await loadTarget();
  return decideStripeFlows(process.env.STRIPE_SECRET_KEY, local);
}

// For `test.beforeEach` of every `@stripe` spec.
export async function skipWithoutStripe(): Promise<void> {
  const decision = await decideFlows();
  test.skip(!decision.run, decision.run ? undefined : decision.reason);
}

// Finds the connected account the app made for the tenant, which proves Stripe has it, and marks it
// for the cleanup. The app itself writes only the tenant id.
export async function markConnectedAccount({
  tenantId,
  name,
  since,
}: {
  tenantId: string;
  name: string;
  since: Date;
}): Promise<void> {
  const decision = await decideFlows();
  if (!decision.run) {
    throw new Error(`[e2e] no Stripe: ${decision.reason}`);
  }
  const stripe = new Stripe(decision.key);
  const gte = Math.floor((since.getTime() - CLOCK_SKEW_MS) / 1000);
  for await (const account of stripe.accounts.list({ created: { gte }, limit: 100 })) {
    if (account.metadata?.tenant_id === tenantId) {
      await stripe.accounts.update(account.id, { metadata: { [E2E_ACCOUNT_METADATA_KEY]: name } });
      return;
    }
  }
  throw new Error("[e2e] Stripe has no connected account of the tenant");
}

export function isCheckout(url: URL): boolean {
  return url.protocol === "https:" && url.hostname === "checkout.stripe.com";
}

// Pays on Stripe's hosted Checkout with the test card. The page must already be on its way there.
export async function payOnCheckout(page: Page): Promise<void> {
  await page.waitForURL(isCheckout, { waitUntil: "commit" });
  // Before any card is typed: only a test mode session.
  expect(new URL(page.url()).pathname).toContain("cs_test_");

  const cardNumber = page.getByRole("textbox", { name: "Card number" });
  await expect(cardNumber).toBeVisible({ timeout: 30_000 });
  await cardNumber.fill("4242 4242 4242 4242");
  await page.getByRole("textbox", { name: "Expiration" }).fill("12 / 34");
  await page.getByRole("textbox", { name: "CVC" }).fill("123");
  await page.getByRole("textbox", { name: "Cardholder name" }).fill("E2E Guest");

  // Stripe chooses these fields by the runner's IP address.
  const country = page.getByRole("combobox", { name: "Country or region" });
  if (await country.isVisible()) {
    await country.selectOption("DE");
  }
  const postalCode = page.getByRole("textbox", { name: /ZIP|Postal code/i });
  if (await postalCode.isVisible()) {
    await postalCode.fill("10115");
  }
  // Ticked, it asks for a phone number.
  const saveCard = page.getByRole("checkbox", { name: /Save my information/i });
  if (await saveCard.isVisible()) {
    await saveCard.uncheck();
  }

  // Never "Pay with Link".
  await page.getByRole("button", { name: /^Pay(?! with)/ }).click();
}
