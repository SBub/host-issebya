import { formatPrice } from "@/lib/unit-display";

// Subscription status to plan. Mirrors public.apply_stripe_event, which is the source of truth
// (the stripe_billing_subscription migration in supabase/migrations).
const PRO_STATUSES: readonly string[] = ["active", "trialing", "past_due"];

export function grantsPro(status: string | null | undefined): boolean {
  return status != null && PRO_STATUSES.includes(status);
}

export function planForStatus(status: string | null | undefined): "pro" | "free" {
  return grantsPro(status) ? "pro" : "free";
}

export type SubscriptionRow = {
  status: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
};

// "22 January 2027": the European day-month-year order, in UTC like Stripe's period end.
const PERIOD_END_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

// One line for the Plan page, e.g. "Renews on 1 January 2027."
export function subscriptionLabel(row: SubscriptionRow | null): string {
  if (!row) {
    return "No subscription.";
  }
  if (!row.current_period_end || !grantsPro(row.status)) {
    return `Subscription: ${row.status}.`;
  }
  const date = PERIOD_END_FORMAT.format(new Date(row.current_period_end));
  return row.cancel_at_period_end ? `Ends on ${date}.` : `Renews on ${date}.`;
}

// "€29 per month": whole amounts without cents.
export function planPriceText(cents: number, currency: string, interval: string): string {
  return `${formatPrice(cents, currency.toUpperCase(), { wholeWithoutCents: true })} per ${interval}`;
}

// The Pro price shown on the Plan page, from the Stripe price the checkout charges; null when it
// is not a fixed recurring price.
export function proPriceText(price: {
  unit_amount: number | null;
  currency: string;
  recurring: { interval: string } | null;
}): string | null {
  if (price.unit_amount === null || !price.recurring) {
    return null;
  }
  return planPriceText(price.unit_amount, price.currency, price.recurring.interval);
}

// The Plan page's form messages.
export const CHECKOUT_FAILED_TEXT = "Could not start the checkout. Please try again.";
export const PORTAL_FAILED_TEXT = "Could not open billing. Please try again.";
export const RELOAD_TEXT = "Please reload the page and try again.";
export const NO_BILLING_TEXT = "There is no billing account yet. Upgrade to Pro first.";
