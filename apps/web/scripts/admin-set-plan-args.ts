import { grantsPro } from "../src/lib/billing";
import { isUuid } from "../src/lib/uuid";

export const KNOWN_PLANS = ["free", "pro"] as const;
export type KnownPlan = (typeof KNOWN_PLANS)[number];

export const SET_PLAN_USAGE = `usage: yarn workspace web admin:set-plan --tenant <uuid> --plan <${KNOWN_PLANS.join("|")}>`;

function isKnownPlan(value: string): value is KnownPlan {
  return (KNOWN_PLANS as readonly string[]).includes(value);
}

// Parses `--tenant <uuid> --plan <plan>` (in any order); throws a usage error otherwise.
export function parseSetPlanArgs(argv: readonly string[]): { tenant: string; plan: KnownPlan } {
  let tenant: string | undefined;
  let plan: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--tenant" && value !== undefined) {
      tenant = value;
      i += 1;
    } else if (flag === "--plan" && value !== undefined) {
      plan = value;
      i += 1;
    } else {
      throw new Error(`unexpected argument ${JSON.stringify(flag)}\n${SET_PLAN_USAGE}`);
    }
  }
  if (!tenant || !isUuid(tenant)) {
    throw new Error(`--tenant must be a tenant uuid\n${SET_PLAN_USAGE}`);
  }
  if (!plan || !isKnownPlan(plan)) {
    throw new Error(`--plan must be one of ${KNOWN_PLANS.join(", ")}\n${SET_PLAN_USAGE}`);
  }
  return { tenant, plan };
}

// A subscription that grants pro is what the billing webhook keeps applying: a manual plan change
// holds only until its next event.
export function activeSubscriptionWarning(
  row: { status: string; stripe_subscription_id: string } | null,
): string | null {
  if (!row || !grantsPro(row.status)) {
    return null;
  }
  return `warning: tenant has an active Stripe subscription ${row.stripe_subscription_id} (${row.status}); the next billing webhook will overwrite this plan`;
}
