import { Box, Heading, Text } from "@radix-ui/themes";
import type { SupabaseClient } from "@supabase/supabase-js";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { periodStart, usageInput, usageMessage, usageState } from "@/lib/usage";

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
    .select("used, included, overage_percent")
    .eq("tenant_id", tenantId)
    .eq("period_start", periodStart(new Date()))
    .maybeSingle();
  if (quotaError) {
    return failOnDbError({ status: quotaStatus, error: quotaError }, "Could not load usage");
  }

  const state = usageState(usageInput(planRow, quota));
  const message = usageMessage(state);

  return (
    <Box mt="3">
      <Heading as="h3" size="3" mb="1">
        Usage
      </Heading>
      <Text as="p" size="2">
        Replies this month: {state.used} of {state.included}
      </Text>
      {state.included > 0 ? (
        <progress
          value={Math.min(state.used, state.included)}
          max={state.included}
          aria-label={`AI replies used this month: ${state.used} of ${state.included}`}
          style={{ width: "100%", maxWidth: "320px" }}
        />
      ) : null}
      {message ? (
        <Text as="p" size="2" color="amber">
          {message}
        </Text>
      ) : null}
    </Box>
  );
}
