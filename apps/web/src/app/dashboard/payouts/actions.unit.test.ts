import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONNECT_COUNTRY_TEXT,
  CONNECT_FAILED_TEXT,
  NO_ACCOUNT_TEXT,
  REFRESH_FAILED_TEXT,
  REFRESH_SENT_TEXT,
} from "@/lib/connect";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import { fakeSupabase, ok, type FakeCall, type FakeHandler } from "@/testing/fake-supabase";

const OWNED = "00000000-0000-0000-0000-00000000000a";
const OTHER = "00000000-0000-0000-0000-00000000000b";

const state = vi.hoisted(() => ({ client: null as unknown }));
const createExpressAccount = vi.hoisted(() =>
  vi.fn(async (_args: Record<string, unknown>) => "acct_new"),
);
const createOnboardingLink = vi.hoisted(() =>
  vi.fn(async (_args: Record<string, unknown>) => "https://connect.stripe.test/setup/s/1"),
);
const createDashboardLink = vi.hoisted(() =>
  vi.fn(async (_args: Record<string, unknown>) => "https://connect.stripe.test/express/login"),
);
const sendConnectEvent = vi.hoisted(() =>
  vi.fn(async (_event: Record<string, unknown>) => undefined),
);
const stripeClient = vi.hoisted(() => vi.fn(() => ({ fake: "stripe" })));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/lib/connect-onboarding", () => ({
  createExpressAccount,
  createOnboardingLink,
  createDashboardLink,
}));
vi.mock("@/lib/connect-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connect-events")>()),
  sendConnectEvent,
}));
vi.mock("@/lib/stripe", () => ({
  stripeClient,
  stripeKeyEnv: () => ({ secretKey: "sk_test_abc", appUrl: "http://localhost:3011" }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT:${path}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

const { openStripeDashboard, refreshStatus, startOnboarding } =
  await import("@/app/dashboard/payouts/actions");

type Account = { stripe_account_id: string | null; stripe_account_details_submitted?: boolean };

function use(role: "owner" | "staff", account: Account = { stripe_account_id: null }): FakeCall[] {
  const tenant = {
    id: OWNED,
    plan: "free",
    stripe_customer_id: null,
    stripe_account_transfers_active: false,
    stripe_account_payouts_enabled: false,
    stripe_account_details_submitted: false,
    stripe_account_disabled_reason: null,
    ...account,
  };
  const handler: FakeHandler = (call) => {
    if (call.table === "tenant_member") {
      return ok([{ tenant_id: OWNED, role }]);
    }
    if (call.table === "tenant") {
      return ok(tenant);
    }
    throw new Error(`unexpected ${call.table}`);
  };
  const fake = fakeSupabase(handler, { id: "owner-user", email: "owner@test.local" } as {
    id: string;
  });
  state.client = fake.client;
  return fake.calls;
}

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.set(key, value);
  }
  return data;
}

function clearMocks(): void {
  createExpressAccount.mockClear();
  createOnboardingLink.mockClear();
  createDashboardLink.mockClear();
  sendConnectEvent.mockClear();
  stripeClient.mockClear();
}

describe("startOnboarding", () => {
  beforeEach(clearMocks);

  it("creates the account for the session's tenant, hands the link over and redirects", async () => {
    const calls = use("owner");
    await expect(
      startOnboarding(INITIAL_FORM_STATE, form({ country: "DE", tenant_id: OTHER })),
    ).rejects.toThrow("REDIRECT:https://connect.stripe.test/setup/s/1");
    expect(createExpressAccount.mock.calls[0]?.[0]).toMatchObject({
      tenantId: OWNED,
      country: "DE",
      email: "owner@test.local",
    });
    expect(createExpressAccount).toHaveBeenCalledWith(
      expect.objectContaining({ now: expect.any(Date) }),
    );
    expect(sendConnectEvent).toHaveBeenCalledWith({
      id: `connect-link-${OWNED}-acct_new`,
      name: "connect/account.link",
      data: { tenant_id: OWNED, account_id: "acct_new" },
    });
    expect(createOnboardingLink.mock.calls[0]?.[0]).toMatchObject({
      accountId: "acct_new",
      baseUrl: "http://localhost:3011",
    });
    // The forged tenant_id never reaches a query or Stripe.
    expect(JSON.stringify(calls)).not.toContain(OTHER);
    expect(JSON.stringify(createExpressAccount.mock.calls)).not.toContain(OTHER);
  });

  it("reuses a linked account and ignores the country", async () => {
    use("owner", { stripe_account_id: "acct_linked" });
    await expect(startOnboarding(INITIAL_FORM_STATE, form({}))).rejects.toThrow(/REDIRECT/);
    expect(createExpressAccount).not.toHaveBeenCalled();
    expect(sendConnectEvent.mock.calls[0]?.[0]).toMatchObject({
      id: `connect-link-${OWNED}-acct_linked`,
    });
  });

  it("refuses a country outside the list before calling Stripe", async () => {
    use("owner");
    for (const entries of [{}, { country: "US" }] as Record<string, string>[]) {
      const result = await startOnboarding(INITIAL_FORM_STATE, form(entries));
      expect(result).toMatchObject({ status: "error", message: CONNECT_COUNTRY_TEXT });
    }
    expect(stripeClient).not.toHaveBeenCalled();
    expect(createExpressAccount).not.toHaveBeenCalled();
  });

  it("sends staff to the dashboard and never calls Stripe or Inngest", async () => {
    use("staff");
    await expect(startOnboarding(INITIAL_FORM_STATE, form({ country: "DE" }))).rejects.toThrow(
      "REDIRECT:/dashboard",
    );
    expect(stripeClient).not.toHaveBeenCalled();
    expect(sendConnectEvent).not.toHaveBeenCalled();
  });

  it("reports a failed hand-off and creates no onboarding link", async () => {
    use("owner");
    sendConnectEvent.mockRejectedValueOnce(new Error("inngest down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await startOnboarding(INITIAL_FORM_STATE, form({ country: "DE" }));
    expect(result).toMatchObject({ status: "error", message: CONNECT_FAILED_TEXT });
    expect(createOnboardingLink).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("reports a Stripe error with its message, code and request id", async () => {
    use("owner");
    const message = "You can only create new accounts if you've signed up for Connect";
    createExpressAccount.mockRejectedValueOnce(
      Object.assign(new Error(message), {
        type: "StripeInvalidRequestError",
        code: "platform_not_connect",
        requestId: "req_123",
      }),
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await startOnboarding(INITIAL_FORM_STATE, form({ country: "DE" }));
    expect(result).toMatchObject({ status: "error", message: CONNECT_FAILED_TEXT });
    expect(errors).toHaveBeenCalledWith("[connect] could not start the onboarding", {
      tenant_id: OWNED,
      error: "StripeInvalidRequestError",
      code: "platform_not_connect",
      message,
      request_id: "req_123",
    });
    expect(JSON.stringify(errors.mock.calls)).not.toContain("sk_test_abc");
    expect(sendConnectEvent).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe("refreshStatus", () => {
  beforeEach(clearMocks);

  it("sends a refresh with the minute bucket id", async () => {
    use("owner", { stripe_account_id: "acct_linked" });
    vi.useFakeTimers({ now: new Date("2026-12-18T09:05:30.000Z"), toFake: ["Date"] });
    const result = await refreshStatus(INITIAL_FORM_STATE);
    vi.useRealTimers();
    expect(result).toMatchObject({ status: "saved", message: REFRESH_SENT_TEXT });
    expect(sendConnectEvent).toHaveBeenCalledWith({
      id: `connect-refresh-${OWNED}-202612180905`,
      name: "connect/account.refresh",
      data: { tenant_id: OWNED },
    });
  });

  it("reports a failed send", async () => {
    use("owner", { stripe_account_id: "acct_linked" });
    sendConnectEvent.mockRejectedValueOnce(new Error("inngest down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await refreshStatus(INITIAL_FORM_STATE);
    expect(result).toMatchObject({ status: "error", message: REFRESH_FAILED_TEXT });
    errors.mockRestore();
  });

  it("sends staff to the dashboard", async () => {
    use("staff");
    await expect(refreshStatus(INITIAL_FORM_STATE)).rejects.toThrow("REDIRECT:/dashboard");
    expect(sendConnectEvent).not.toHaveBeenCalled();
  });
});

describe("openStripeDashboard", () => {
  beforeEach(clearMocks);

  it("refuses without an account or before details are submitted", async () => {
    for (const account of [
      { stripe_account_id: null },
      { stripe_account_id: "acct_linked", stripe_account_details_submitted: false },
    ]) {
      use("owner", account);
      const result = await openStripeDashboard(INITIAL_FORM_STATE);
      expect(result).toMatchObject({ status: "error", message: NO_ACCOUNT_TEXT });
    }
    expect(createDashboardLink).not.toHaveBeenCalled();
  });

  it("opens the Express dashboard of the linked account", async () => {
    use("owner", { stripe_account_id: "acct_linked", stripe_account_details_submitted: true });
    await expect(openStripeDashboard(INITIAL_FORM_STATE)).rejects.toThrow(
      "REDIRECT:https://connect.stripe.test/express/login",
    );
    expect(createDashboardLink.mock.calls[0]?.[0]).toMatchObject({ accountId: "acct_linked" });
  });

  it("sends staff to the dashboard", async () => {
    use("staff", { stripe_account_id: "acct_linked", stripe_account_details_submitted: true });
    await expect(openStripeDashboard(INITIAL_FORM_STATE)).rejects.toThrow("REDIRECT:/dashboard");
    expect(createDashboardLink).not.toHaveBeenCalled();
  });
});
