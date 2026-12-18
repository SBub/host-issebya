import { describe, expect, it, vi } from "vitest";
import {
  connectAccountIdempotencyKey,
  createDashboardLink,
  createExpressAccount,
  createOnboardingLink,
  type ConnectStripe,
} from "@/lib/connect-onboarding";

const TENANT = "00000000-0000-0000-0000-00000000000a";

function fakeStripe() {
  const stripe = {
    accounts: {
      create: vi.fn(async () => ({ id: "acct_new" })),
      createLoginLink: vi.fn(async () => ({ url: "https://connect.stripe.test/express/login" })),
    },
    accountLinks: {
      create: vi.fn(async () => ({ url: "https://connect.stripe.test/setup/s/1" })),
    },
  };
  return stripe as typeof stripe & ConnectStripe;
}

describe("createExpressAccount", () => {
  it("creates a transfers-only Express account keyed by the tenant", async () => {
    const stripe = fakeStripe();
    const id = await createExpressAccount({
      stripe,
      tenantId: TENANT,
      country: "DE",
      email: "owner@test.local",
    });
    expect(id).toBe("acct_new");
    expect(stripe.accounts.create).toHaveBeenCalledWith(
      {
        type: "express",
        country: "DE",
        email: "owner@test.local",
        capabilities: { transfers: { requested: true } },
        metadata: { tenant_id: TENANT },
      },
      { idempotencyKey: `connect-account-${TENANT}` },
    );
    expect(connectAccountIdempotencyKey(TENANT)).toBe(`connect-account-${TENANT}`);
  });

  it("leaves out a missing email", async () => {
    const stripe = fakeStripe();
    await createExpressAccount({ stripe, tenantId: TENANT, country: "FR", email: null });
    const calls = stripe.accounts.create.mock.calls as unknown as [Record<string, unknown>][];
    expect(calls[0]?.[0]).not.toHaveProperty("email");
  });
});

describe("createOnboardingLink", () => {
  it("returns to the payouts pages of the app", async () => {
    const stripe = fakeStripe();
    const url = await createOnboardingLink({
      stripe,
      accountId: "acct_1",
      baseUrl: "http://localhost:3011",
    });
    expect(url).toBe("https://connect.stripe.test/setup/s/1");
    expect(stripe.accountLinks.create).toHaveBeenCalledWith({
      account: "acct_1",
      type: "account_onboarding",
      refresh_url: "http://localhost:3011/dashboard/payouts?refresh=1",
      return_url: "http://localhost:3011/dashboard/payouts/return",
    });
  });
});

describe("createDashboardLink", () => {
  it("creates a login link for the account", async () => {
    const stripe = fakeStripe();
    const url = await createDashboardLink({ stripe, accountId: "acct_1" });
    expect(url).toBe("https://connect.stripe.test/express/login");
    expect(stripe.accounts.createLoginLink).toHaveBeenCalledWith("acct_1");
  });
});
