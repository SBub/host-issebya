export const USAGE_USAGE = "usage: yarn workspace web admin:usage --month YYYY-MM";

const MONTH = /^(\d{4})-(\d{2})$/;

export interface UsageMonth {
  // tenant_quota.period_start and usage_event.period_start of the month.
  periodStart: string;
  // UTC bounds of the month, from inclusive, to exclusive (llm_call.started_at).
  from: string;
  to: string;
}

// Parses `--month YYYY-MM`; throws a usage error otherwise.
export function parseUsageArgs(argv: readonly string[]): UsageMonth {
  if (argv.length !== 2 || argv[0] !== "--month") {
    throw new Error(USAGE_USAGE);
  }
  const match = MONTH.exec(argv[1] as string);
  const year = Number(match?.[1]);
  const month = Number(match?.[2]);
  if (!match || month < 1 || month > 12) {
    throw new Error(`--month must be a month like 2026-12\n${USAGE_USAGE}`);
  }
  return {
    periodStart: `${match[1]}-${match[2]}-01`,
    from: new Date(Date.UTC(year, month - 1, 1)).toISOString(),
    to: new Date(Date.UTC(year, month, 1)).toISOString(),
  };
}
