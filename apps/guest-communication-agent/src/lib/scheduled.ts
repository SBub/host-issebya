import { Middleware } from "inngest";
import { createAdminClient } from "@/lib/supabase";

// What every scheduled function shares (issue #338): its trigger, and an empty run that costs one
// Inngest execution. See app_docs/inngest-executions-budget.md.

// No cron on Vercel Preview: a staging run starts by hand, with the event cron/<function-id>.run.
export function scheduledTriggers(
  functionId: string,
  cron: string,
  vercelEnv: string | undefined = process.env.VERCEL_ENV,
): [{ cron: string }] | [{ event: string }] {
  return vercelEnv === "preview" ? [{ event: `cron/${functionId}.run` }] : [{ cron }];
}

// Adds isReplay to the handler's context: true once the run has a memoized step.
export class ReplayMiddleware extends Middleware.BaseMiddleware {
  readonly id = "replay";

  override transformFunctionInput(arg: Middleware.TransformFunctionInputArgs) {
    return { ...arg, ctx: { ...arg.ctx, isReplay: Object.keys(arg.steps).length > 0 } };
  }
}

// LANDMINE: the claim makes its own check false (it leases or moves the rows), so on a replay the
// check must not decide: an early return there would drop the rows the run has claimed.
export async function runWhenDue<T>({
  isReplay,
  isDue,
  idle,
  work,
}: {
  isReplay: boolean;
  isDue: () => Promise<boolean>;
  idle: T;
  work: () => Promise<T>;
}): Promise<T> {
  if (!isReplay && !(await isDue())) {
    return idle;
  }
  return work();
}

// Calls one of the read-only <...>_due database checks. An error fails the run, so Inngest retries it.
export async function anyDue(rpc: string): Promise<boolean> {
  const { data, error } = await createAdminClient().rpc(rpc);
  if (error) {
    throw new Error(`[scheduled] ${rpc} failed: ${error.message}`);
  }
  return data === true;
}
