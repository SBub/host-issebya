import { subscriptionLabel, type SubscriptionRow } from "@/lib/billing";
import { loadOwnedTenant } from "@/lib/billing-tenant";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { manageBilling, upgradeToPro } from "@/app/dashboard/plan/actions";
import { ManageBillingForm, UpgradeForm } from "@/app/dashboard/plan/plan-forms";
import { UsageCard } from "@/app/dashboard/usage-card";

const PLAN_NAMES: Record<string, string> = { free: "Free", pro: "Pro" };

// The owner's plan (issue #60): the current plan, the subscription, this month's usage, and
// Upgrade to Pro (Stripe Checkout) or Manage billing (Customer Portal). Staff and visitors are
// sent away by loadOwnedTenant, as the actions do.
export default async function PlanPage() {
  const supabase = await createClient();
  const { tenant } = await loadOwnedTenant(supabase);

  // The tenant filter picks the owned tenant; RLS still decides.
  const { data, error, status } = await supabase
    .from("tenant_subscription")
    .select("status, current_period_end, cancel_at_period_end")
    .eq("tenant_id", tenant.id)
    .maybeSingle();
  if (error) {
    return failOnDbError({ status, error }, "Could not load the subscription");
  }
  const subscription = data as SubscriptionRow | null;

  return (
    <main>
      <h1>Plan</h1>
      <p>Plan: {PLAN_NAMES[tenant.plan] ?? tenant.plan}</p>
      <p>{subscriptionLabel(subscription)}</p>
      <UsageCard supabase={supabase} tenantId={tenant.id} plan={tenant.plan} />
      {tenant.plan === "free" ? (
        <UpgradeForm action={upgradeToPro} requestId={crypto.randomUUID()} />
      ) : null}
      {tenant.stripe_customer_id ? <ManageBillingForm action={manageBilling} /> : null}
    </main>
  );
}
