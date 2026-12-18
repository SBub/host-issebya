import type { ConnectCountry } from "@/lib/connect";
import { payoutsRefreshPath, payoutsReturnPath } from "@/lib/routes";

// The part of the Stripe client the Payouts page uses, so tests inject a fake and never call
// Stripe.
export type ConnectStripe = {
  accounts: {
    create(
      params: {
        type: "express";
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

// One key per tenant: a double "Set up payouts" within Stripe's 24 hour window is one account.
export function connectAccountIdempotencyKey(tenantId: string): string {
  return `connect-account-${tenantId}`;
}

// An Express account that receives transfers only. metadata.tenant_id is what the link job checks
// before it links the account to the tenant.
export async function createExpressAccount({
  stripe,
  tenantId,
  country,
  email,
}: {
  stripe: ConnectStripe;
  tenantId: string;
  country: ConnectCountry;
  email: string | null;
}): Promise<string> {
  const account = await stripe.accounts.create(
    {
      type: "express",
      country,
      ...(email ? { email } : {}),
      capabilities: { transfers: { requested: true } },
      metadata: { tenant_id: tenantId },
    },
    { idempotencyKey: connectAccountIdempotencyKey(tenantId) },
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
