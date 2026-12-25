import type { ConnectCountry } from "@/lib/connect";
import { payoutsRefreshPath, payoutsReturnPath } from "@/lib/routes";

// The part of the Stripe client the Payouts page uses, so tests inject a fake and never call
// Stripe.
export type ConnectStripe = {
  accounts: {
    create(
      params: {
        controller: {
          losses: { payments: "stripe" };
          fees: { payer: "application" };
          stripe_dashboard: { type: "express" };
          requirement_collection: "stripe";
        };
        country: string;
        email?: string;
        capabilities: { transfers: { requested: boolean } };
        metadata: Record<string, string>;
      },
      options: { idempotencyKey: string },
    ): Promise<{ id: string }>;
    createLoginLink(id: string): Promise<{ url: string }>;
  };
  accountLinks: {
    create(params: {
      account: string;
      type: "account_onboarding";
      refresh_url: string;
      return_url: string;
    }): Promise<{ url: string }>;
  };
};

// One key per tenant per 10-minute UTC window (issue #241): a double "Set up payouts" is one
// account, while a failed attempt (cached by Stripe for 24 hours under its key) blocks retries for
// at most 10 minutes. The window is a dedupe bucket, not a business date.
export function connectAccountIdempotencyKey(tenantId: string, now: Date): string {
  const bucket = `${now.toISOString().slice(0, 15).replace(/[-T:]/g, "")}0`;
  return `connect-account-${tenantId}-${bucket}`;
}

// An account with the Express dashboard that receives transfers only. Controller properties, never
// the legacy `type`: Stripe refuses `type` with our platform as the losses collector (issue #295).
// metadata.tenant_id is what the link job checks before it links the account to the tenant.
export async function createExpressAccount({
  stripe,
  tenantId,
  country,
  email,
  now,
}: {
  stripe: ConnectStripe;
  tenantId: string;
  country: ConnectCountry;
  email: string | null;
  now: Date;
}): Promise<string> {
  const account = await stripe.accounts.create(
    {
      controller: {
        losses: { payments: "stripe" },
        fees: { payer: "application" },
        stripe_dashboard: { type: "express" },
        requirement_collection: "stripe",
      },
      country,
      ...(email ? { email } : {}),
      capabilities: { transfers: { requested: true } },
      metadata: { tenant_id: tenantId },
    },
    { idempotencyKey: connectAccountIdempotencyKey(tenantId, now) },
  );
  return account.id;
}

// A fresh single-use onboarding URL; never cached or logged.
export async function createOnboardingLink({
  stripe,
  accountId,
  baseUrl,
}: {
  stripe: ConnectStripe;
  accountId: string;
  baseUrl: string;
}): Promise<string> {
  const link = await stripe.accountLinks.create({
    account: accountId,
    type: "account_onboarding",
    refresh_url: `${baseUrl}${payoutsRefreshPath}`,
    return_url: `${baseUrl}${payoutsReturnPath}`,
  });
  return link.url;
}

// The Express dashboard login URL; never stored or logged.
export async function createDashboardLink({
  stripe,
  accountId,
}: {
  stripe: ConnectStripe;
  accountId: string;
}): Promise<string> {
  const link = await stripe.accounts.createLoginLink(accountId);
  return link.url;
}
