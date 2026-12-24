import type { SupabaseClient } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { loadOwnedTenant } from "@/lib/billing-tenant";
import { payoutsPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";

export type PayoutsTenant = {
  id: string;
  stripe_account_id: string | null;
  stripe_account_transfers_active: boolean;
  stripe_account_payouts_enabled: boolean;
  stripe_account_details_submitted: boolean;
  stripe_account_disabled_reason: string | null;
};

// The owned tenant's Connect account and readiness, read under RLS (only the service role writes
// them). Staff and visitors are sent away by loadOwnedTenant.
export async function loadPayoutsTenant(
  supabase: SupabaseClient,
): Promise<{ tenant: PayoutsTenant; email: string | null }> {
  const { tenant: owned, email } = await loadOwnedTenant(supabase, payoutsPath);
  // The id filter picks the owned tenant; RLS still decides.
  const { data, error, status } = await supabase
    .from("tenant")
    .select(
      "id, stripe_account_id, stripe_account_transfers_active, stripe_account_payouts_enabled, stripe_account_details_submitted, stripe_account_disabled_reason",
    )
    .eq("id", owned.id)
    .maybeSingle();
  if (error) {
    return failOnDbError({ status, error }, "Could not load the payouts account");
  }
  if (!data) {
    redirect("/dashboard");
  }
  return { tenant: data as PayoutsTenant, email };
}
