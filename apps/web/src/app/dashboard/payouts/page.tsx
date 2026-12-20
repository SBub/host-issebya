import type { PayoutsState } from "@/lib/connect";
import { loadPayoutsTenant } from "@/lib/connect-tenant";
import { loadRecentTransfers } from "@/lib/payout-transfers";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import {
  openStripeDashboard,
  refreshStatus,
  startOnboarding,
} from "@/app/dashboard/payouts/actions";
import { PayoutsStatus } from "@/app/dashboard/payouts/payouts-forms";
import { RecentTransfers } from "@/app/dashboard/payouts/recent-transfers";
import { PageHeader } from "@/app/page-header";

export const dynamic = "force-dynamic";

// The owner's payouts (Stripe Connect, issue #161): whether payouts are ready, and Set up payouts
// / Continue setup (Stripe-hosted onboarding), Refresh status and Open Stripe dashboard. Staff and
// visitors are sent away by loadPayoutsTenant, as the actions do.
export default async function PayoutsPage({
  searchParams,
}: {
  searchParams: Promise<{ refresh?: string | string[] }>;
}) {
  const supabase = await createClient();
  const { tenant } = await loadPayoutsTenant(supabase);

  const { data, error, status } = await supabase.rpc("tenant_bookings_ready", {
    p_tenant_id: tenant.id,
  });
  if (error) {
    return failOnDbError({ status, error }, "Could not load the payouts status");
  }

  const state: PayoutsState = {
    linked: tenant.stripe_account_id !== null,
    transfersActive: tenant.stripe_account_transfers_active,
    payoutsEnabled: tenant.stripe_account_payouts_enabled,
    detailsSubmitted: tenant.stripe_account_details_submitted,
    disabledReason: tenant.stripe_account_disabled_reason,
    bookingsReady: typeof data === "boolean" ? data : null,
  };
  const transfers = await loadRecentTransfers(supabase, tenant.id);
  if ("failed" in transfers) {
    return failOnDbError(transfers.failed, "Could not load the recent payouts");
  }
  const { refresh } = await searchParams;

  return (
    <main>
      <PageHeader title="Payouts" />
      <PayoutsStatus
        state={state}
        linkExpired={refresh === "1"}
        actions={{ startOnboarding, refreshStatus, openStripeDashboard }}
      />
      <RecentTransfers rows={transfers.rows} />
    </main>
  );
}
