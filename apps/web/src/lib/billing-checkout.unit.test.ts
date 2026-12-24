import { describe, expect, it } from "vitest";
import {
  checkoutIdempotencyKey,
  customerIdempotencyKey,
  openPortalSession,
  startCheckoutSession,
  type BillingStripe,
} from "@/lib/billing-checkout";

const TENANT = "00000000-0000-0000-0000-00000000000a";
const REQUEST = "00000000-0000-0000-0009-000000000001";
const BASE = "http://localhost:3011";

// Stripe's idempotency: a repeated key returns the first result, and a key reused with different
// parameters is rejected. Search finds customers by metadata.tenant_id unless `searchLag` hides
// them (Stripe search is eventually consistent).
function fakeStripe({
  existing = [],
  searchLag = false,
}: { existing?: { id: string; tenantId: string }[]; searchLag?: boolean } = {}) {
  const calls: { op: string; params: unknown; key?: string }[] = [];
  const sessions = new Map<string, { id: string; url: string }>();
  const customers = new Map<string, { id: string; params: string }>();
  const byTenant = new Map<string, string[]>();
  for (const { id, tenantId } of existing) {
    byTenant.set(tenantId, [...(byTenant.get(tenantId) ?? []), id]);
  }
  const stripe: BillingStripe = {
    customers: {
      async create(params, { idempotencyKey }) {
        calls.push({ op: "customers.create", params, key: idempotencyKey });
        const seen = customers.get(idempotencyKey);
        if (seen) {
          if (seen.params !== JSON.stringify(params)) {
            throw new Error("idempotency_error: key reused with different parameters");
          }
          return { id: seen.id };
        }
        const id = `cus_${customers.size + 1}`;
        customers.set(idempotencyKey, { id, params: JSON.stringify(params) });
        const tenantId = params.metadata.tenant_id ?? "";
        byTenant.set(tenantId, [...(byTenant.get(tenantId) ?? []), id]);
        return { id };
      },
      async search(params) {
        calls.push({ op: "customers.search", params });
        const tenantId = /metadata\['tenant_id'\]:'([^']*)'/.exec(params.query)?.[1] ?? "";
        const ids = searchLag ? [] : (byTenant.get(tenantId) ?? []);
        return { data: ids.slice(0, params.limit ?? 10).map((id) => ({ id })) };
      },
    },
    checkout: {
      sessions: {
        async create(params, { idempotencyKey }) {
          calls.push({ op: "checkout.sessions.create", params, key: idempotencyKey });
          const n = sessions.size + 1;
          const session = sessions.get(idempotencyKey) ?? {
            id: `cs_${n}`,
            url: `https://checkout.stripe.test/cs_${n}`,
          };
          sessions.set(idempotencyKey, session);
          return session;
        },
      },
    },
    billingPortal: {
      sessions: {
        async create(params) {
          calls.push({ op: "billingPortal.sessions.create", params });
          return { url: "https://billing.stripe.test/p_1" };
        },
      },
    },
  };
  return { stripe, calls, sessions, customers };
}

function start(
  stripe: BillingStripe,
  overrides: { customerId?: string | null; requestId?: string; ownerEmail?: string } = {},
) {
  return startCheckoutSession({
    stripe,
    tenantId: TENANT,
    customerId: overrides.customerId ?? null,
    ownerEmail: overrides.ownerEmail ?? "owner@test.local",
    requestId: overrides.requestId ?? REQUEST,
    priceId: "price_pro",
    baseUrl: BASE,
  });
}

describe("startCheckoutSession", () => {
  it("returns one session for a double submit with the same request id", async () => {
    const { stripe, calls, sessions } = fakeStripe();
    const first = await start(stripe);
    const second = await start(stripe);
    expect(second).toBe(first);
    expect(sessions.size).toBe(1);
    const keys = calls.filter((c) => c.op === "checkout.sessions.create").map((c) => c.key);
    expect(keys).toEqual([`checkout-${TENANT}-${REQUEST}`, `checkout-${TENANT}-${REQUEST}`]);
  });

  it("uses a different key for a different request id", async () => {
    const { stripe, sessions } = fakeStripe();
    await start(stripe);
    await start(stripe, { requestId: "00000000-0000-0000-0009-000000000002" });
    expect(sessions.size).toBe(2);
    expect(checkoutIdempotencyKey(TENANT, "r")).toBe(`checkout-${TENANT}-r`);
  });

  it("creates the customer once with the tenant id, idempotently", async () => {
    const { stripe, calls } = fakeStripe();
    await start(stripe);
    const create = calls.find((c) => c.op === "customers.create");
    expect(create).toEqual({
      op: "customers.create",
      params: { email: "owner@test.local", metadata: { tenant_id: TENANT } },
      key: customerIdempotencyKey(TENANT, {
        email: "owner@test.local",
        metadata: { tenant_id: TENANT },
      }),
    });
    expect(create?.key?.startsWith(`customer-${TENANT}-`)).toBe(true);
  });

  it("reuses an existing customer found by tenant id", async () => {
    const { stripe, calls } = fakeStripe({ existing: [{ id: "cus_existing", tenantId: TENANT }] });
    await start(stripe);
    expect(calls.find((c) => c.op === "customers.search")?.params).toEqual({
      query: `metadata['tenant_id']:'${TENANT}'`,
      limit: 1,
    });
    expect(calls.some((c) => c.op === "customers.create")).toBe(false);
    const session = calls.find((c) => c.op === "checkout.sessions.create");
    expect(session?.params).toMatchObject({ customer: "cus_existing" });
  });

  it("a changed email gives a new customer key", async () => {
    const metadata = { tenant_id: TENANT };
    const old = customerIdempotencyKey(TENANT, { email: "old@test.local", metadata });
    expect(customerIdempotencyKey(TENANT, { email: "new@test.local", metadata })).not.toBe(old);
    expect(customerIdempotencyKey(TENANT, { email: "old@test.local", metadata })).toBe(old);

    const { stripe } = fakeStripe({ searchLag: true });
    await expect(start(stripe, { ownerEmail: "old@test.local" })).resolves.toMatch(/^https:/);
    await expect(
      start(stripe, {
        ownerEmail: "new@test.local",
        requestId: "00000000-0000-0000-0009-000000000002",
      }),
    ).resolves.toMatch(/^https:/);
  });

  it("a retry during search lag reuses the same customer", async () => {
    const { stripe, calls, customers } = fakeStripe({ searchLag: true });
    await start(stripe);
    await start(stripe, { requestId: "00000000-0000-0000-0009-000000000002" });
    const keys = calls.filter((c) => c.op === "customers.create").map((c) => c.key);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(customers.size).toBe(1);
    const used = calls
      .filter((c) => c.op === "checkout.sessions.create")
      .map((c) => (c.params as { customer: string }).customer);
    expect(used).toEqual(["cus_1", "cus_1"]);
  });

  it("reuses a stored customer", async () => {
    const { stripe, calls } = fakeStripe();
    await start(stripe, { customerId: "cus_stored" });
    expect(calls.some((c) => c.op === "customers.create")).toBe(false);
    expect(calls.some((c) => c.op === "customers.search")).toBe(false);
    const session = calls.find((c) => c.op === "checkout.sessions.create");
    expect(session?.params).toMatchObject({ customer: "cus_stored" });
  });

  it("asks for a subscription to the pro price that names the tenant", async () => {
    const { stripe, calls } = fakeStripe();
    await start(stripe, { customerId: "cus_stored" });
    const session = calls.find((c) => c.op === "checkout.sessions.create");
    expect(session?.params).toEqual({
      mode: "subscription",
      customer: "cus_stored",
      line_items: [{ price: "price_pro", quantity: 1 }],
      client_reference_id: TENANT,
      metadata: { tenant_id: TENANT },
      subscription_data: { metadata: { tenant_id: TENANT } },
      success_url: `${BASE}/dashboard/plan/return?result=success`,
      cancel_url: `${BASE}/dashboard/plan/return?result=cancelled`,
    });
  });
});

describe("openPortalSession", () => {
  it("opens the portal for the customer and returns to the Plan page", async () => {
    const { stripe, calls } = fakeStripe();
    const url = await openPortalSession({ stripe, customerId: "cus_stored", baseUrl: BASE });
    expect(url).toBe("https://billing.stripe.test/p_1");
    expect(calls).toEqual([
      {
        op: "billingPortal.sessions.create",
        params: { customer: "cus_stored", return_url: `${BASE}/dashboard/plan` },
      },
    ]);
  });
});
