// The host's monthly AI reply allowance (issue #59, D8). Pure, shared by the dashboard Usage card.
// The limit matches reserve_reply: included plus ceil(included * overage_percent / 100).

type UsageLevel = "none" | "ok" | "warning" | "overage" | "limit";

export interface UsageState {
  used: number;
  included: number;
  limit: number;
  // 0 to 100, capped, for the progress bar.
  percent: number;
  level: UsageLevel;
}

const WARNING_PERCENT = 80;

// The first day of the calendar month of `now` in UTC, as YYYY-MM-01 (tenant_quota.period_start).
export function periodStart(now: Date): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}-01`;
}

interface UsageInput {
  used: number;
  included: number;
  overagePercent: number;
}

// The month's quota row freezes included and overage_percent, so it wins over the plan's current
// values; the plan applies only while the month has no row yet (nothing reserved).
export function usageInput(
  plan: { included_replies: number; overage_percent: number } | null,
  quota: { used: number; included: number; overage_percent: number } | null,
): UsageInput {
  if (quota) {
    return { used: quota.used, included: quota.included, overagePercent: quota.overage_percent };
  }
  return {
    used: 0,
    included: plan?.included_replies ?? 0,
    overagePercent: plan?.overage_percent ?? 0,
  };
}

export function usageState({ used, included, overagePercent }: UsageInput): UsageState {
  const limit = included + Math.ceil((included * overagePercent) / 100);
  const percent = included > 0 ? Math.min(100, Math.round((used * 100) / included)) : 0;
  let level: UsageLevel;
  if (included === 0) {
    level = "none";
  } else if (used >= limit) {
    level = "limit";
  } else if (used > included) {
    level = "overage";
  } else if (used * 100 >= included * WARNING_PERCENT) {
    level = "warning";
  } else {
    level = "ok";
  }
  return { used, included, limit, percent, level };
}

export function usageMessage(state: UsageState): string | null {
  switch (state.level) {
    case "none":
      return "Your plan includes no AI replies.";
    case "warning":
      return `You have used ${state.percent} percent of this month's replies.`;
    case "overage":
      return "You have used all included replies. A small extra allowance keeps conversations going.";
    case "limit":
      return "Monthly reply limit reached. The assistant now tells guests you will reply personally.";
    case "ok":
      return null;
  }
}
