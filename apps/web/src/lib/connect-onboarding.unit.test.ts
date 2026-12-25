import { describe, expect, it, vi } from "vitest";
import {
  connectAccountIdempotencyKey,
  createDashboardLink,
  createExpressAccount,
  createOnboardingLink,
  type ConnectStripe,
} from "@/lib/connect-onboarding";

const TENANT = "00000000-0000-0000-0000-00000000000a";
const AT_0907 = new Date("2026-12-18T09:07:30.000Z");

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
  it("creates a transfers-only account with controller properties keyed by the tenant", async () => {
    const stripe = fakeStripe();
    const id = await createExpressAccount({
      stripe,
      tenantId: TENANT,
      country: "DE",
      email: "owner@test.local",
      now: AT_0907,
    });
    expect(id).toBe("acct_new");
    expect(stripe.accounts.create).toHaveBeenCalledWith(
      {
        controller: {
          losses: { payments: "stripe" },
          fees: { payer: "application" },
          stripe_dashboard: { type: "express" },
          requirement_collection: "stripe",
        },
        country: "DE",
        email: "owner@test.local",
        capabilities: { transfers: { requested: true } },
        metadata: { tenant_id: TENANT },
      },
      { idempotencyKey: `connect-account-${TENANT}-202612180900` },
    );
    const calls = stripe.accounts.create.mock.calls as unknown as [Record<string, unknown>][];
    expect(calls[0]?.[0]).not.toHaveProperty("type");
  });

  it("two presses in the same 10-minute window use the same key", () => {
    const first = connectAccountIdempotencyKey(TENANT, new Date("2026-12-18T09:00:00.000Z"));
    const second = connectAccountIdempotencyKey(TENANT, new Date("2026-12-18T09:09:59.000Z"));
    expect(first).toBe(`connect-account-${TENANT}-202612180900`);
    expect(second).toBe(first);
  });

  it("a press after a failed attempt in a later window uses a new key", async () => {
    const stripe = fakeStripe();
    stripe.accounts.create.mockRejectedValueOnce(new Error("connect not enabled"));
    const args = { stripe, tenantId: TENANT, country: "DE" as const, email: null };
    await expect(createExpressAccount({ ...args, now: AT_0907 })).rejects.toThrow(
      "connect not enabled",
    );
    await expect(
      createExpressAccount({ ...args, now: new Date("2026-12-18T09:12:00.000Z") }),
    ).resolves.toBe("acct_new");
    const calls = stripe.accounts.create.mock.calls as unknown as [
      unknown,
      { idempotencyKey: string },
    ][];
    expect(calls.map((call) => call[1].idempotencyKey)).toEqual([
      `connect-account-${TENANT}-202612180900`,
      `connect-account-${TENANT}-202612180910`,
    ]);
  });

  it("leaves out a missing email", async () => {
    const stripe = fakeStripe();
    await createExpressAccount({
      stripe,
      tenantId: TENANT,
      country: "FR",
      email: null,
      now: AT_0907,
    });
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
