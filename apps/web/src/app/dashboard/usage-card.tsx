import type { SupabaseClient } from "@supabase/supabase-js";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { periodStart, usageMessage, usageState } from "@/lib/usage";

// The tenant's AI replies this month (issue #59). Both reads run as the user under RLS; the
// tenant filter picks one of the user's tenants, it does not replace RLS. Never shows cost.
export async function UsageCard({
  supabase,
  tenantId,
  plan,
}: {
  supabase: SupabaseClient;
  tenantId: string;
  plan: string;
}) {
  const {
    data: planRow,
    error: planError,
    status: planStatus,
  } = await supabase
    .from("plan")
    .select("included_replies, overage_percent")
    .eq("name", plan)
    .maybeSingle();
  if (planError) {
    return failOnDbError({ status: planStatus, error: planError }, "Could not load the plan");
  }

  // No row yet: nothing was reserved this month.
  const {
    data: quota,
    error: quotaError,
    status: quotaStatus,
  } = await supabase
    .from("tenant_quota")
    .select("used, included")
    .eq("tenant_id", tenantId)
    .eq("period_start", periodStart(new Date()))
    .maybeSingle();
  if (quotaError) {
    return failOnDbError({ status: quotaStatus, error: quotaError }, "Could not load usage");
  }

  const state = usageState({
    used: quota?.used ?? 0,
    included: quota?.included ?? planRow?.included_replies ?? 0,
    overagePercent: planRow?.overage_percent ?? 0,
  });
  const message = usageMessage(state);

  return (
    <>
      <h3>Usage</h3>
      <p>
        Replies this month: {state.used} of {state.included}
      </p>
      {state.included > 0 ? (
        <progress
          value={Math.min(state.used, state.included)}
          max={state.included}
          aria-label={`AI replies used this month: ${state.used} of ${state.included}`}
        />
      ) : null}
      {message ? <p>{message}</p> : null}
    </>
  );
}
