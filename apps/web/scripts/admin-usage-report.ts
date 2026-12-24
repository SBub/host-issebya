import type { KnownPlan } from "./admin-set-plan-args";

// What a tenant pays us per month, in USD. A constant: the Stripe price (STRIPE_PRICE_PRO) is not
// read here, keep the two in step.
export const PLAN_PRICE_USD: Record<KnownPlan, number> = { free: 0, pro: 29 };

export interface UsageTenant {
  id: string;
  name: string;
  plan: string;
}

export interface UsageRow {
  tenant: string;
  plan: string;
  repliesCharged: number;
  llmCalls: number;
  costUsd: number;
  marginUsd: number;
}

function planPrice(plan: string): number {
  return (PLAN_PRICE_USD as Record<string, number>)[plan] ?? 0;
}

export interface UsageCall {
  tenant_id: string;
  cost_usd: number | string | null;
  purpose?: string;
}

// Online eval judge calls are platform cost, never a tenant's (issue #93).
const PLATFORM_PURPOSES = new Set(["eval_judge"]);

// A missing cost (OpenRouter returned none) counts as 0.
export function summarizeUsage(
  tenants: UsageTenant[],
  charged: { tenant_id: string }[],
  calls: UsageCall[],
): UsageRow[] {
  return tenants.map((tenant) => {
    const tenantCalls = calls.filter(
      (call) => call.tenant_id === tenant.id && !PLATFORM_PURPOSES.has(call.purpose ?? ""),
    );
    const costUsd = tenantCalls.reduce((sum, call) => sum + (Number(call.cost_usd) || 0), 0);
    return {
      tenant: tenant.name,
      plan: tenant.plan,
      repliesCharged: charged.filter((event) => event.tenant_id === tenant.id).length,
      llmCalls: tenantCalls.length,
      costUsd,
      marginUsd: planPrice(tenant.plan) - costUsd,
    };
  });
}

export function formatUsageTable(rows: UsageRow[]): string {
  const header = ["tenant", "plan", "replies charged", "llm calls", "cost USD", "margin USD"];
  const body = rows.map((row) => [
    row.tenant,
    row.plan,
    String(row.repliesCharged),
    String(row.llmCalls),
    row.costUsd.toFixed(4),
    row.marginUsd.toFixed(4),
  ]);
  const widths = header.map((title, column) =>
    Math.max(title.length, ...body.map((cells) => (cells[column] as string).length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] as number))
      .join("  ")
      .trimEnd();
  return [line(header), ...body.map(line)].join("\n");
}
