import { createHash } from "node:crypto";
import { planPath, planReturnPath } from "@/lib/routes";

type IdempotentOptions = { idempotencyKey: string };

type CustomerParams = { email?: string; metadata: Record<string, string> };

// The part of the Stripe client the Plan page uses, so tests inject a fake and never call Stripe.
export type BillingStripe = {
  customers: {
    create(params: CustomerParams, options: IdempotentOptions): Promise<{ id: string }>;
    search(params: { query: string; limit?: number }): Promise<{ data: { id: string }[] }>;
  };
  checkout: {
    sessions: {
      create(
        params: {
          mode: "subscription";
          customer: string;
          line_items: { price: string; quantity: number }[];
          client_reference_id: string;
          metadata: Record<string, string>;
          subscription_data: { metadata: Record<string, string> };
          success_url: string;
          cancel_url: string;
        },
        options: IdempotentOptions,
      ): Promise<{ id: string; url: string | null }>;
    };
  };
  billingPortal: {
    sessions: {
      create(params: { customer: string; return_url: string }): Promise<{ url: string }>;
    };
  };
};

export function checkoutIdempotencyKey(tenantId: string, requestId: string): string {
  return `checkout-${tenantId}-${requestId}`;
}

// The parameters are part of the key: Stripe rejects a key reused with different parameters
// within 24 hours, so a changed owner email gives a new key instead of an idempotency_error.
export function customerIdempotencyKey(tenantId: string, params: CustomerParams): string {
  const hash = createHash("sha256").update(JSON.stringify(params)).digest("hex").slice(0, 16);
  return `customer-${tenantId}-${hash}`;
}

// LANDMINE: the customer is linked to the tenant only by the webhook, so an abandoned Checkout
// leaves a customer the tenant does not know. Search reuses it (the tenant id is a uuid from the
// database, never form input). Search is eventually consistent (a new customer can be missing for
// about a minute), so the keyed create stays as the guard for a quick retry.
async function findOrCreateCustomer({
  stripe,
  tenantId,
  ownerEmail,
}: {
  stripe: BillingStripe;
  tenantId: string;
  ownerEmail: string | null;
}): Promise<string> {
  const found = await stripe.customers.search({
    query: `metadata['tenant_id']:'${tenantId}'`,
    limit: 1,
  });
  const existing = found.data[0];
  if (existing) {
    return existing.id;
  }
  const params: CustomerParams = {
    ...(ownerEmail ? { email: ownerEmail } : {}),
    metadata: { tenant_id: tenantId },
  };
  const customer = await stripe.customers.create(params, {
    idempotencyKey: customerIdempotencyKey(tenantId, params),
  });
  return customer.id;
}

// A Checkout Session in subscription mode for the pro price. The same request id (one rendered
// Plan page) gives the same idempotency key, so a double submit returns the same session. The
// tenant is linked to the customer only by the signed webhook (client_reference_id).
export async function startCheckoutSession({
  stripe,
  tenantId,
  customerId,
  ownerEmail,
  requestId,
  priceId,
  baseUrl,
}: {
  stripe: BillingStripe;
  tenantId: string;
  customerId: string | null;
  ownerEmail: string | null;
  requestId: string;
  priceId: string;
  baseUrl: string;
}): Promise<string> {
  const metadata = { tenant_id: tenantId };
  const customer = customerId ?? (await findOrCreateCustomer({ stripe, tenantId, ownerEmail }));
  const session = await stripe.checkout.sessions.create(
    {
      mode: "subscription",
      customer,
      line_items: [{ price: priceId, quantity: 1 }],
      client_reference_id: tenantId,
      metadata,
      subscription_data: { metadata },
      success_url: `${baseUrl}${planReturnPath("success")}`,
      cancel_url: `${baseUrl}${planReturnPath("cancelled")}`,
    },
    { idempotencyKey: checkoutIdempotencyKey(tenantId, requestId) },
  );
  if (!session.url) {
    throw new Error("Stripe returned a Checkout Session without a URL");
  }
  return session.url;
}

export async function openPortalSession({
  stripe,
  customerId,
  baseUrl,
}: {
  stripe: BillingStripe;
  customerId: string;
  baseUrl: string;
}): Promise<string> {
  const session = await stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${baseUrl}${planPath}`,
  });
  return session.url;
}
