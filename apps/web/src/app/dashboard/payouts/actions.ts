"use server";

import { redirect } from "next/navigation";
import {
  CONNECT_COUNTRY_TEXT,
  CONNECT_FAILED_TEXT,
  NO_ACCOUNT_TEXT,
  REFRESH_FAILED_TEXT,
  REFRESH_SENT_TEXT,
  isConnectCountry,
  type ConnectCountry,
} from "@/lib/connect";
import {
  CONNECT_ACCOUNT_LINK,
  CONNECT_ACCOUNT_REFRESH,
  connectLinkEventId,
  connectRefreshEventId,
  sendConnectEvent,
} from "@/lib/connect-events";
import {
  createDashboardLink,
  createExpressAccount,
  createOnboardingLink,
} from "@/lib/connect-onboarding";
import { loadPayoutsTenant } from "@/lib/connect-tenant";
import { nextFormState, type FormState } from "@/lib/form-state";
import { stripeClient, stripeKeyEnv } from "@/lib/stripe";
import { createClient } from "@/lib/supabase/server";

function logConnectError(what: string, tenantId: string, err: unknown): void {
  console.error(`[connect] ${what}`, {
    tenant_id: tenantId,
    error:
      err && typeof err === "object" && "type" in err
        ? String((err as { type: unknown }).type)
        : err instanceof Error
          ? err.name
          : "unknown",
  });
}

// Creates (or reuses) the owned tenant's Express account, hands the link to the agent job and
// sends the owner to Stripe-hosted onboarding. The tenant comes from the session, never from the
// form; the web app writes nothing (the agent links the account with the service role).
export async function startOnboarding(prev: FormState, formData: FormData): Promise<FormState> {
  const supabase = await createClient();
  const { tenant, email } = await loadPayoutsTenant(supabase);

  // A linked tenant reuses its account (the country is ignored); otherwise the country decides.
  const country = formData.get("country");
  let target: { accountId: string } | { country: ConnectCountry };
  if (tenant.stripe_account_id) {
    target = { accountId: tenant.stripe_account_id };
  } else if (isConnectCountry(country)) {
    target = { country };
  } else {
    return nextFormState(prev, { status: "error", message: CONNECT_COUNTRY_TEXT });
  }

  let url: string;
  try {
    const env = stripeKeyEnv();
    const stripe = stripeClient(env.secretKey);
    const accountId =
      "accountId" in target
        ? target.accountId
        : await createExpressAccount({
            stripe,
            tenantId: tenant.id,
            country: target.country,
            email,
          });
    await sendConnectEvent({
      id: connectLinkEventId(tenant.id, accountId),
      name: CONNECT_ACCOUNT_LINK,
      data: { tenant_id: tenant.id, account_id: accountId },
    });
    url = await createOnboardingLink({ stripe, accountId, baseUrl: env.appUrl });
  } catch (err) {
    logConnectError("could not start the onboarding", tenant.id, err);
    return nextFormState(prev, { status: "error", message: CONNECT_FAILED_TEXT });
  }
  redirect(url);
}

// Asks the agent to read the account from Stripe again.
export async function refreshStatus(prev: FormState): Promise<FormState> {
  const supabase = await createClient();
  const { tenant } = await loadPayoutsTenant(supabase);
  try {
    await sendConnectEvent({
      id: connectRefreshEventId(tenant.id, new Date()),
      name: CONNECT_ACCOUNT_REFRESH,
      data: { tenant_id: tenant.id },
    });
  } catch (err) {
    logConnectError("could not request a refresh", tenant.id, err);
    return nextFormState(prev, { status: "error", message: REFRESH_FAILED_TEXT });
  }
  return nextFormState(prev, { status: "saved", message: REFRESH_SENT_TEXT });
}

// Opens the Stripe Express dashboard of the owned tenant's account.
export async function openStripeDashboard(prev: FormState): Promise<FormState> {
  const supabase = await createClient();
  const { tenant } = await loadPayoutsTenant(supabase);
  if (!tenant.stripe_account_id || !tenant.stripe_account_details_submitted) {
    return nextFormState(prev, { status: "error", message: NO_ACCOUNT_TEXT });
  }

  let url: string;
  try {
    const env = stripeKeyEnv();
    url = await createDashboardLink({
      stripe: stripeClient(env.secretKey),
      accountId: tenant.stripe_account_id,
    });
  } catch (err) {
    logConnectError("could not open the Stripe dashboard", tenant.id, err);
    return nextFormState(prev, { status: "error", message: CONNECT_FAILED_TEXT });
  }
  redirect(url);
}
