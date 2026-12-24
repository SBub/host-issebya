import { Box, Progress } from "@radix-ui/themes";
import type { SupabaseClient } from "@supabase/supabase-js";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { periodStart, usageInput, usageMessage, usageState, type UsageState } from "@/lib/usage";

// The tenant's AI replies this month (issue #59). Both reads run as the user under RLS; the
// tenant filter picks one of the user's tenants, it does not replace RLS. Never shows cost.
export async function loadUsage(
  supabase: SupabaseClient,
  tenantId: string,
  plan: string,
): Promise<{ state: UsageState; message: string | null }> {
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
    .select("used, included, overage_percent")
    .eq("tenant_id", tenantId)
    .eq("period_start", periodStart(new Date()))
    .maybeSingle();
  if (quotaError) {
    return failOnDbError({ status: quotaStatus, error: quotaError }, "Could not load usage");
  }

  const state = usageState(usageInput(planRow, quota));
  return { state, message: usageMessage(state) };
}

// The progress bar of the replies used this month, shared by the dashboard and the Plan page.
export function UsageBar({ state }: { state: UsageState }) {
  if (state.included <= 0) return null;
  return (
    <Box asChild style={{ height: "var(--space-2)", flex: "none" }}>
      <Progress
        size="2"
        value={Math.min(100, (state.used / state.included) * 100)}
        aria-label={`AI replies used this month: ${state.used} of ${state.included}`}
        color={state.used >= state.included ? "amber" : undefined}
      />
    </Box>
  );
}
