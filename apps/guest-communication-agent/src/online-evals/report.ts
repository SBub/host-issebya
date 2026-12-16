import { escalationRates, percent } from "@/judges/metrics";
import type { JudgeVersions } from "@/online-evals/sample";

// The online eval report per tenant (eval:online-report), pure: from public.eval_online_report
// rows to a sorted summary and a plain text table.

export interface OnlineReportRow {
  tenant_id: string;
  tenant_name: string;
  replies_scored: number;
  groundedness_pass: number;
  groundedness_fail: number;
  groundedness_unsure: number;
  escalation_tp: number;
  escalation_fp: number;
  escalation_fn: number;
  escalation_tn: number;
  escalation_unsure: number;
  // numeric comes back from PostgREST as a number or a string.
  judge_cost_usd: number | string | null;
}

export interface TenantSummary {
  tenantId: string;
  tenantName: string;
  repliesScored: number;
  // Percentages 0 to 100, null when the denominator is 0. unsure verdicts are left out of rates.
  groundednessRate: number | null;
  groundednessUnsure: number;
  escalationPrecision: number | null;
  escalationRecall: number | null;
  escalationUnsure: number;
  judgeCostUsd: number;
  belowThreshold: boolean;
}

export interface ReportThresholds {
  minGroundedness: number;
  minScored: number;
}

function compareRates(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

// Tenants under the threshold first (only with at least minScored scored replies), then by
// groundedness pass rate ascending, then by name.
export function summariseOnlineReport(
  rows: OnlineReportRow[],
  { minGroundedness, minScored }: ReportThresholds,
): TenantSummary[] {
  const summaries = rows.map((row): TenantSummary => {
    const groundednessRate = percent(
      row.groundedness_pass,
      row.groundedness_pass + row.groundedness_fail,
    );
    const { precision, recall } = escalationRates({
      tp: row.escalation_tp,
      fp: row.escalation_fp,
      fn: row.escalation_fn,
    });
    return {
      tenantId: row.tenant_id,
      tenantName: row.tenant_name,
      repliesScored: row.replies_scored,
      groundednessRate,
      groundednessUnsure: row.groundedness_unsure,
      escalationPrecision: precision,
      escalationRecall: recall,
      escalationUnsure: row.escalation_unsure,
      judgeCostUsd: Number(row.judge_cost_usd) || 0,
      belowThreshold:
        groundednessRate !== null &&
        groundednessRate < minGroundedness &&
        row.replies_scored >= minScored,
    };
  });
  return summaries.sort(
    (a, b) =>
      Number(b.belowThreshold) - Number(a.belowThreshold) ||
      compareRates(a.groundednessRate, b.groundednessRate) ||
      a.tenantName.localeCompare(b.tenantName) ||
      a.tenantId.localeCompare(b.tenantId),
  );
}

function rate(value: number | null): string {
  return value === null ? "-" : `${value.toFixed(1)}%`;
}

export function formatOnlineReport(
  summaries: TenantSummary[],
  {
    days,
    versions,
    thresholds,
  }: { days: number; versions: JudgeVersions; thresholds: ReportThresholds },
): string {
  const header = [
    "",
    "tenant",
    "scored",
    "grounded",
    "g unsure",
    "esc precision",
    "esc recall",
    "e unsure",
    "judge USD",
  ];
  const body = summaries.map((row) => [
    row.belowThreshold ? "!" : "",
    row.tenantName,
    String(row.repliesScored),
    rate(row.groundednessRate),
    String(row.groundednessUnsure),
    rate(row.escalationPrecision),
    rate(row.escalationRecall),
    String(row.escalationUnsure),
    row.judgeCostUsd.toFixed(4),
  ]);
  const widths = header.map((title, column) =>
    Math.max(title.length, ...body.map((cells) => (cells[column] as string).length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] as number))
      .join("  ")
      .trimEnd();
  const replies = summaries.reduce((sum, row) => sum + row.repliesScored, 0);
  const cost = summaries.reduce((sum, row) => sum + row.judgeCostUsd, 0);
  const below = summaries.filter((row) => row.belowThreshold).length;
  return [
    `Online evals, last ${days} day(s). Judges: groundedness ${versions.groundedness}, escalation ${versions.escalation}.`,
    summaries.length === 0 ? "No scored replies." : [line(header), ...body.map(line)].join("\n"),
    `Total: ${replies} replies scored, judge cost USD ${cost.toFixed(4)}.`,
    `! = groundedness under ${thresholds.minGroundedness}% with at least ${thresholds.minScored} scored replies (${below} tenant(s)).`,
  ].join("\n\n");
}
