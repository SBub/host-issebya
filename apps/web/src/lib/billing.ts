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

// One line for the Plan page, e.g. "Subscription: active, renews 2027-01-01".
export function subscriptionLabel(row: SubscriptionRow | null): string {
  if (!row) {
    return "No subscription.";
  }
  const date = row.current_period_end ? row.current_period_end.slice(0, 10) : null;
  if (!date) {
    return `Subscription: ${row.status}.`;
  }
  if (!grantsPro(row.status)) {
    return `Subscription: ${row.status}.`;
  }
  return row.cancel_at_period_end
    ? `Subscription: ${row.status}, cancels at period end (${date}).`
    : `Subscription: ${row.status}, renews ${date}.`;
}

// The Plan page's form messages.
export const CHECKOUT_FAILED_TEXT = "Could not start the checkout. Please try again.";
export const PORTAL_FAILED_TEXT = "Could not open billing. Please try again.";
export const RELOAD_TEXT = "Please reload the page and try again.";
export const NO_BILLING_TEXT = "There is no billing account yet. Upgrade to Pro first.";
