import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { parseUsageArgs, type UsageMonth } from "./admin-usage-args";
import { formatUsageTable, summarizeUsage, type UsageTenant } from "./admin-usage-report";
import { isLocalUrl, readSupabaseStatusEnv } from "./local-supabase-env";

// Local-only operator report (issue #59): charged replies, llm_call count, cost and margin per
// tenant for one month. Like admin-set-plan.ts, it reads the service role key from
// `yarn supabase status -o env`, never from an env file, refuses any non-local URL, and is never
// imported by app code.

const PAGE = 1000;

// Every row: PostgREST caps one response at its max rows.
async function readAll<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) {
      throw new Error(error.message);
    }
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) {
      return rows;
    }
  }
}

async function report(supabase: SupabaseClient, month: UsageMonth): Promise<string> {
  const tenants = await readAll<UsageTenant>((from, to) =>
    supabase.from("tenant").select("id, name, plan").order("name").order("id").range(from, to),
  );
  const charged = await readAll<{ tenant_id: string }>((from, to) =>
    supabase
      .from("usage_event")
      .select("tenant_id")
      .eq("status", "charged")
      .eq("period_start", month.periodStart)
      .order("id")
      .range(from, to),
  );
  const calls = await readAll<{ tenant_id: string; cost_usd: number | string | null }>((from, to) =>
    supabase
      .from("llm_call")
      .select("tenant_id, cost_usd")
      .gte("started_at", month.from)
      .lt("started_at", month.to)
      .order("id")
      .range(from, to),
  );
  return formatUsageTable(summarizeUsage(tenants, charged, calls));
}

async function main(): Promise<number> {
  let month: UsageMonth;
  try {
    month = parseUsageArgs(process.argv.slice(2));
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
  try {
    console.log(await report(supabase, month));
  } catch (error) {
    console.error(`could not read usage: ${(error as Error).message}`);
    return 1;
  }
  return 0;
}

process.exitCode = await main();
