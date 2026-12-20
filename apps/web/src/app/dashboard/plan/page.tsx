import { Callout, Card, Flex, Text } from "@radix-ui/themes";
import { subscriptionLabel, type SubscriptionRow } from "@/lib/billing";
import { loadOwnedTenant } from "@/lib/billing-tenant";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { manageBilling, upgradeToPro } from "@/app/dashboard/plan/actions";
import { ManageBillingForm, UpgradeForm } from "@/app/dashboard/plan/plan-forms";
import { UsageCard } from "@/app/dashboard/usage-card";
import { PageHeader } from "@/app/page-header";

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
      <PageHeader title="Plan" />
      <Card size="3">
        <Text as="p" weight="bold">
          Plan: {PLAN_NAMES[tenant.plan] ?? tenant.plan}
        </Text>
        <Callout.Root color={tenant.plan === "free" ? "gray" : "green"} size="1" my="3">
          <Callout.Text>{subscriptionLabel(subscription)}</Callout.Text>
        </Callout.Root>
        <UsageCard supabase={supabase} tenantId={tenant.id} plan={tenant.plan} />
        <Flex gap="3" mt="4" wrap="wrap">
          {tenant.plan === "free" ? (
            <UpgradeForm action={upgradeToPro} requestId={crypto.randomUUID()} />
          ) : null}
          {tenant.stripe_customer_id ? <ManageBillingForm action={manageBilling} /> : null}
        </Flex>
      </Card>
    </main>
  );
}
