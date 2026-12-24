import { beforeEach, describe, expect, it, vi } from "vitest";
import { CHECKOUT_FAILED_TEXT, NO_BILLING_TEXT, RELOAD_TEXT } from "@/lib/billing";
import { INITIAL_FORM_STATE } from "@/lib/form-state";
import { fakeSupabase, ok, type FakeCall, type FakeHandler } from "@/testing/fake-supabase";

const OWNED = "00000000-0000-0000-0000-00000000000a";
const OTHER = "00000000-0000-0000-0000-00000000000b";
const REQUEST = "00000000-0000-0000-0009-000000000001";

const state = vi.hoisted(() => ({ client: null as unknown }));
const startCheckoutSession = vi.hoisted(() =>
  vi.fn(async (_args: Record<string, unknown>) => "https://checkout.stripe.test/cs_1"),
);
const openPortalSession = vi.hoisted(() =>
  vi.fn(async (_args: Record<string, unknown>) => "https://billing.stripe.test/p_1"),
);
const stripeClient = vi.hoisted(() => vi.fn(() => ({ fake: "stripe" })));

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.client }));
vi.mock("@/lib/billing-checkout", () => ({ startCheckoutSession, openPortalSession }));
vi.mock("@/lib/stripe", () => ({
  stripeClient,
  stripeEnv: () => ({
    secretKey: "sk_test_abc",
    pricePro: "price_pro",
    appUrl: "http://localhost:3011",
  }),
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

const { manageBilling, upgradeToPro } = await import("@/app/dashboard/plan/actions");

type Tenant = { id: string; plan: string; stripe_customer_id: string | null };

function use(
  role: "owner" | "staff",
  tenant: Tenant = { id: OWNED, plan: "free", stripe_customer_id: null },
): FakeCall[] {
  const handler: FakeHandler = (call) => {
    if (call.table === "tenant_member") {
      return ok([{ tenant_id: tenant.id, role }]);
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

describe("upgradeToPro", () => {
  beforeEach(() => {
    startCheckoutSession.mockClear();
    openPortalSession.mockClear();
    stripeClient.mockClear();
  });

  it("starts the checkout for the owned tenant and redirects to Stripe", async () => {
    const calls = use("owner");
    await expect(
      upgradeToPro(INITIAL_FORM_STATE, form({ request_id: REQUEST, tenant_id: OTHER })),
    ).rejects.toThrow("REDIRECT:https://checkout.stripe.test/cs_1");
    expect(startCheckoutSession).toHaveBeenCalledTimes(1);
    expect(startCheckoutSession.mock.calls[0]?.[0]).toMatchObject({
      tenantId: OWNED,
      customerId: null,
      ownerEmail: "owner@test.local",
      requestId: REQUEST,
      priceId: "price_pro",
      baseUrl: "http://localhost:3011",
    });
    // The forged tenant_id never reaches a query.
    expect(JSON.stringify(calls)).not.toContain(OTHER);
  });

  it("reuses the stored Stripe customer", async () => {
    use("owner", { id: OWNED, plan: "free", stripe_customer_id: "cus_stored" });
    await expect(upgradeToPro(INITIAL_FORM_STATE, form({ request_id: REQUEST }))).rejects.toThrow(
      /REDIRECT/,
    );
    expect(startCheckoutSession.mock.calls[0]?.[0]).toMatchObject({ customerId: "cus_stored" });
  });

  it("sends staff to the dashboard and never calls Stripe", async () => {
    use("staff");
    await expect(upgradeToPro(INITIAL_FORM_STATE, form({ request_id: REQUEST }))).rejects.toThrow(
      "REDIRECT:/dashboard",
    );
    expect(startCheckoutSession).not.toHaveBeenCalled();
    expect(stripeClient).not.toHaveBeenCalled();
  });

  it("refuses a missing or malformed request id", async () => {
    use("owner");
    const cases: Record<string, string>[] = [{}, { request_id: "not-a-uuid" }];
    for (const entries of cases) {
      const result = await upgradeToPro(INITIAL_FORM_STATE, form(entries));
      expect(result).toMatchObject({ status: "error", message: RELOAD_TEXT });
    }
    expect(startCheckoutSession).not.toHaveBeenCalled();
  });

  it("sends a tenant already on pro back to the Plan page", async () => {
    use("owner", { id: OWNED, plan: "pro", stripe_customer_id: "cus_stored" });
    await expect(upgradeToPro(INITIAL_FORM_STATE, form({ request_id: REQUEST }))).rejects.toThrow(
      "REDIRECT:/dashboard/plan",
    );
    expect(startCheckoutSession).not.toHaveBeenCalled();
  });

  it("reports a Stripe error as a form message", async () => {
    use("owner");
    startCheckoutSession.mockRejectedValueOnce(
      Object.assign(new Error("card"), { type: "StripeAPIError" }),
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await upgradeToPro(INITIAL_FORM_STATE, form({ request_id: REQUEST }));
    expect(result).toMatchObject({ status: "error", message: CHECKOUT_FAILED_TEXT });
    expect(errors).toHaveBeenCalledWith("[billing] could not start the checkout", {
      tenant_id: OWNED,
      error: "StripeAPIError",
    });
    errors.mockRestore();
  });
});

describe("manageBilling", () => {
  beforeEach(() => {
    openPortalSession.mockClear();
  });

  it("refuses a tenant without a Stripe customer", async () => {
    use("owner");
    const result = await manageBilling(INITIAL_FORM_STATE);
    expect(result).toMatchObject({ status: "error", message: NO_BILLING_TEXT });
    expect(openPortalSession).not.toHaveBeenCalled();
  });

  it("opens the portal for the owned tenant's customer", async () => {
    use("owner", { id: OWNED, plan: "pro", stripe_customer_id: "cus_stored" });
    await expect(manageBilling(INITIAL_FORM_STATE)).rejects.toThrow(
      "REDIRECT:https://billing.stripe.test/p_1",
    );
    expect(openPortalSession.mock.calls[0]?.[0]).toMatchObject({ customerId: "cus_stored" });
  });

  it("sends staff to the dashboard", async () => {
    use("staff", { id: OWNED, plan: "pro", stripe_customer_id: "cus_stored" });
    await expect(manageBilling(INITIAL_FORM_STATE)).rejects.toThrow("REDIRECT:/dashboard");
    expect(openPortalSession).not.toHaveBeenCalled();
  });
});
