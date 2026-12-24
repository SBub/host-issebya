import { Badge, Box, Card, Flex, Grid, Heading, Text } from "@radix-ui/themes";
import { Check } from "lucide-react";
import {
  planPriceText,
  proPriceText,
  subscriptionLabel,
  type SubscriptionRow,
} from "@/lib/billing";
import { loadOwnedTenant } from "@/lib/billing-tenant";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { stripeClient, stripeEnv } from "@/lib/stripe";
import { createClient } from "@/lib/supabase/server";
import { manageBilling, upgradeToPro } from "@/app/dashboard/plan/actions";
import { ManageBillingForm, UpgradeForm } from "@/app/dashboard/plan/plan-forms";
import { loadUsage, UsageBar } from "@/app/dashboard/usage-card";
import { PageHeader } from "@/app/page-header";

// What each plan gives, in plain words. The Pro reply count comes from the plan table.
const FREE_FEATURES = [
  "Listings, calendars and bookings",
  "Guest messages in your Inbox",
  "Guest payments and payouts through Stripe",
  "Calendar sync with other booking sites (iCal)",
];
function proFeatures(replies: number | null): string[] {
  return [
    "Everything in Free",
    "The AI assistant answers guests in the chat",
    replies ? `${replies} AI replies a month` : "AI replies every month",
    "Questions it cannot answer come to your Inbox",
  ];
}

// The Pro price from the Stripe price the checkout charges, so the page never shows a different
// amount. Null (price hidden) when Stripe cannot be reached; the checkout still shows it.
async function loadProPrice(): Promise<{
  text: string;
  currency: string;
  interval: string;
} | null> {
  try {
    const { secretKey, pricePro } = stripeEnv();
    const price = await stripeClient(secretKey).prices.retrieve(pricePro);
    const text = proPriceText(price);
    return text && price.recurring
      ? { text, currency: price.currency, interval: price.recurring.interval }
      : null;
  } catch (err) {
    console.error("[billing] price lookup failed", {
      error: err instanceof Error ? err.name : "unknown",
    });
    return null;
  }
}

function PriceLine({ text }: { text: string }) {
  return (
    <Text as="p" size="5" weight="bold" mb="4">
      {text}
    </Text>
  );
}

function FeatureList({ items }: { items: string[] }) {
  return (
    <Flex asChild direction="column" gap="2" p="0" m="0" style={{ listStyle: "none" }}>
      <ul>
        {items.map((item) => (
          <Flex asChild key={item} gap="2" align="start">
            <li>
              <Box style={{ flex: "none", lineHeight: 0, paddingTop: 3 }}>
                <Check size={16} aria-hidden="true" />
              </Box>
              <Text size="2">{item}</Text>
            </li>
          </Flex>
        ))}
      </ul>
    </Flex>
  );
}

// The owner's plan (issue #60): Free and Pro side by side, the current one marked. On Free, Pro
// offers Upgrade to Pro (Stripe Checkout); on Pro it shows the subscription, this month's usage
// and Manage billing (Customer Portal). Staff and visitors are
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

  const isPro = tenant.plan !== "free";
  const { data: proPlan } = await supabase
    .from("plan")
    .select("included_replies")
    .eq("name", "pro")
    .maybeSingle();
  const proReplies = (proPlan as { included_replies: number } | null)?.included_replies ?? null;
  const usage = isPro ? await loadUsage(supabase, tenant.id, tenant.plan) : null;
  const proPrice = await loadProPrice();

  return (
    <main>
      <PageHeader title="Plan" />
      <Grid columns={{ initial: "1", sm: "2" }} gap="4">
        <Card size="3">
          <Flex justify="between" align="center" mb="1">
            <Heading as="h2" size="5">
              Free
            </Heading>
            {isPro ? null : <Badge color="gray">Current plan</Badge>}
          </Flex>
          <Text as="p" size="2" color="gray" mb="3">
            Run your listings and take bookings.
          </Text>
          {proPrice ? (
            <PriceLine text={planPriceText(0, proPrice.currency, proPrice.interval)} />
          ) : null}
          <FeatureList items={FREE_FEATURES} />
        </Card>
        <Card size="3">
          <Flex justify="between" align="center" mb="1">
            <Heading as="h2" size="5">
              Pro
            </Heading>
            {isPro ? <Badge color="gray">Current plan</Badge> : null}
          </Flex>
          <Text as="p" size="2" color="gray" mb="3">
            Let the AI assistant answer your guests.
          </Text>
          {proPrice ? <PriceLine text={proPrice.text} /> : null}
          <FeatureList items={proFeatures(proReplies)} />
          {isPro && usage ? (
            <Box mt="5">
              <Text as="p" size="2" mb="2">
                AI replies this month: {usage.state.used} of {usage.state.included}
              </Text>
              <UsageBar state={usage.state} />
              {usage.message ? (
                <Text as="p" size="2" color="amber" mt="2">
                  {usage.message}
                </Text>
              ) : null}
              <Text as="p" size="2" color="gray" mt="3">
                {subscriptionLabel(subscription)}
              </Text>
            </Box>
          ) : null}
          <Flex gap="3" mt="5" wrap="wrap">
            {isPro ? null : <UpgradeForm action={upgradeToPro} requestId={crypto.randomUUID()} />}
            {tenant.stripe_customer_id ? <ManageBillingForm action={manageBilling} /> : null}
          </Flex>
        </Card>
      </Grid>
    </main>
  );
}
