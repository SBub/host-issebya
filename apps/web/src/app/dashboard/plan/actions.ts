"use server";

import { redirect } from "next/navigation";
import {
  CHECKOUT_FAILED_TEXT,
  NO_BILLING_TEXT,
  PORTAL_FAILED_TEXT,
  RELOAD_TEXT,
} from "@/lib/billing";
import { openPortalSession, startCheckoutSession } from "@/lib/billing-checkout";
import { loadOwnedTenant } from "@/lib/billing-tenant";
import { nextFormState, type FormState } from "@/lib/form-state";
import { planPath } from "@/lib/routes";
import { stripeClient, stripeEnv } from "@/lib/stripe";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

function logStripeError(what: string, tenantId: string, err: unknown): void {
  console.error(`[billing] ${what}`, {
    tenant_id: tenantId,
    error:
      err && typeof err === "object" && "type" in err
        ? String((err as { type: unknown }).type)
        : err instanceof Error
          ? err.name
          : "unknown",
  });
}

// Starts a Stripe Checkout for the caller's owned tenant. The tenant comes from the session,
// never from the form; request_id (one per rendered page) makes a double submit one session.
// The plan changes only when the signed webhook arrives.
export async function upgradeToPro(prev: FormState, formData: FormData): Promise<FormState> {
  const requestId = formData.get("request_id");
  if (typeof requestId !== "string" || !isUuid(requestId)) {
    return nextFormState(prev, { status: "error", message: RELOAD_TEXT });
  }
  const supabase = await createClient();
  const { tenant, email } = await loadOwnedTenant(supabase);
  if (tenant.plan !== "free") {
    redirect(planPath);
  }

  let url: string;
  try {
    const env = stripeEnv();
    url = await startCheckoutSession({
      stripe: stripeClient(env.secretKey),
      tenantId: tenant.id,
      customerId: tenant.stripe_customer_id,
      ownerEmail: email,
      requestId,
      priceId: env.pricePro,
      baseUrl: env.appUrl,
    });
  } catch (err) {
    logStripeError("could not start the checkout", tenant.id, err);
    return nextFormState(prev, { status: "error", message: CHECKOUT_FAILED_TEXT });
  }
  redirect(url);
}

// Opens the Stripe Customer Portal (cancel, change card) for the caller's owned tenant.
export async function manageBilling(prev: FormState): Promise<FormState> {
  const supabase = await createClient();
  const { tenant } = await loadOwnedTenant(supabase);
  if (!tenant.stripe_customer_id) {
    return nextFormState(prev, { status: "error", message: NO_BILLING_TEXT });
  }

  let url: string;
  try {
    const env = stripeEnv();
    url = await openPortalSession({
      stripe: stripeClient(env.secretKey),
      customerId: tenant.stripe_customer_id,
      baseUrl: env.appUrl,
    });
  } catch (err) {
    logStripeError("could not open the portal", tenant.id, err);
    return nextFormState(prev, { status: "error", message: PORTAL_FAILED_TEXT });
  }
  redirect(url);
}
