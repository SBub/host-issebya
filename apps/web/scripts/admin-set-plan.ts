import { createClient } from "@supabase/supabase-js";
import { activeSubscriptionWarning, parseSetPlanArgs } from "./admin-set-plan-args";
import { isLocalUrl, readSupabaseStatusEnv } from "./local-supabase-env";

// Local-only admin tool: sets a tenant's plan on the local Supabase stack (issue #19). The only
// place in apps/web that uses the service role key, read from `yarn supabase status -o env` and
// never from an env file; it refuses any non-local URL. Never imported by app code. Normally the
// Stripe billing webhook sets the plan (issue #60); this stays a support tool and warns when the
// tenant has a subscription that grants pro, since the next webhook overwrites the change.

async function main(): Promise<number> {
  let args: ReturnType<typeof parseSetPlanArgs>;
  try {
    args = parseSetPlanArgs(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }

  const status = await readSupabaseStatusEnv();
  if (!status) {
    console.error("local Supabase is not running (yarn supabase start)");
    return 1;
  }
  const apiUrl = status.API_URL;
  const serviceRoleKey = status.SERVICE_ROLE_KEY;
  if (!apiUrl || !isLocalUrl(apiUrl)) {
    console.error(
      "refusing a non-local Supabase URL: this script only runs against local Supabase",
    );
    return 1;
  }
  if (!serviceRoleKey) {
    console.error("yarn supabase status -o env returned no service role key");
    return 1;
  }

  const supabase = createClient(apiUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: subscription, error: subscriptionError } = await supabase
    .from("tenant_subscription")
    .select("status, stripe_subscription_id")
    .eq("tenant_id", args.tenant)
    .maybeSingle();
  if (subscriptionError) {
    console.error(`could not read the subscription: ${subscriptionError.message}`);
    return 1;
  }
  const warning = activeSubscriptionWarning(subscription);
  if (warning) {
    console.error(warning);
  }

  const { data, error } = await supabase
    .from("tenant")
    .update({ plan: args.plan })
    .eq("id", args.tenant)
    .select("id, plan");
  if (error) {
    console.error(`could not set the plan: ${error.message}`);
    return 1;
  }
  const row = data[0];
  if (!row) {
    console.error(`no tenant ${args.tenant}`);
    return 1;
  }
  console.log(`tenant ${row.id} plan ${row.plan}`);
  return 0;
}

process.exitCode = await main();
