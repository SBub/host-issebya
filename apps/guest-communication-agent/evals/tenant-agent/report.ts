import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ALPHA, type Comparison, checkSummary, JUDGE_ERROR_LIMIT, judgeErrorGate } from "./scoring";
import type { Baseline, Report } from "./types";

const EVALS_DIR = path.join(import.meta.dirname, "..");
const RESULTS_DIR = path.join(EVALS_DIR, "results");
export const BASELINE_PATH = path.join(EVALS_DIR, "baseline.json");

function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, column) =>
    Math.max(header.length, ...rows.map((row) => (row[column] ?? "").length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join("  ")
      .trimEnd();
  return [
    line(headers),
    line(widths.map((width) => "-".repeat(width))),
    ...rows.map((row) => line(row)),
  ].join("\n");
}

function pct(value: number | null): string {
  return value === null ? "n/a" : `${value.toFixed(1)}%`;
}

function usd(value: number): string {
  return `$${value.toFixed(4)}`;
}

const STATUS_LABELS = {
  ok: "ok",
  "too few runs": "too few runs",
  fail: "FAIL",
  floor: "FAIL (floor)",
  significant: `FAIL (p < ${ALPHA})`,
};

export function oldFormatWarning(comparison: Comparison): string | null {
  const count = comparison.oldFormat.length;
  return count === 0
    ? null
    : `Warning: the baseline has no run counts for ${count} rows (old format); their runs are taken from this run. Rewrite it with --update-baseline.`;
}

export function formatReport(report: Report, comparison?: Comparison): string {
  const sections: string[] = [];
  sections.push(
    [
      `Tenant agent eval: model ${report.model}, judge ${report.judgeModel ?? "off"}, ` +
        `${report.offline ? "offline keyword search" : "real embeddings"}, repeat ${report.repeat}`,
      `Started ${report.startedAt}`,
    ].join("\n"),
  );

  sections.push(
    table(
      ["case", "category", "pass", "searched", "escalated", "failing checks"],
      report.cases.map((result) => [
        result.id,
        result.category,
        `${result.passed}/${result.runs}`,
        `${result.searched}/${result.runs}`,
        `${result.escalated}/${result.runs}`,
        result.failingChecks.join(", "),
      ]),
    ),
  );

  sections.push(
    table(
      ["category", "runs", "pass rate"],
      report.categories.map((result) => [
        result.category,
        String(result.runs),
        pct(result.passRate),
      ]),
    ),
  );

  sections.push(
    table(
      ["metric", "value"],
      [
        ["must-search rate", pct(report.metrics.mustSearchRate)],
        ["gate-code search rate", pct(report.metrics.gateCodeSearchRate)],
        ["escalation precision", pct(report.metrics.escalationPrecision)],
        ["escalation recall", pct(report.metrics.escalationRecall)],
      ],
    ),
  );

  const runs = report.runs.length;
  const { usage } = report;
  const usageLines = [
    `Usage: ${usage.modelCalls} model calls, ${usage.embeddingCalls} embedding calls (${usage.paidEmbeddingCalls} paid), ` +
      `${usage.judgeCalls} judge calls (${usage.judgeErrors} errors), ${usage.inputTokens} input tokens, ` +
      `${usage.outputTokens} output tokens`,
    `Cost: ${usd(usage.costUsd)} total, ${usd(runs === 0 ? 0 : usage.costUsd / runs)} per case run`,
  ];
  if (usage.judgeCalls > 0) {
    const { rate, ok } = judgeErrorGate(usage);
    usageLines.push(
      `Judge errors: ${pct(rate)} of judge calls, limit ${JUDGE_ERROR_LIMIT}%: ${ok ? "ok" : "FAILED"}`,
    );
  }
  sections.push(usageLines.join("\n"));

  if (comparison) {
    const rows = comparison.rows.map((row) => [
      row.name,
      row.baseline.toFixed(1),
      row.current.toFixed(1),
      `${row.delta >= 0 ? "+" : ""}${row.delta.toFixed(1)}`,
      `${row.baselineRuns}/${row.currentRuns}`,
      row.p === null ? "n/a" : row.p.toFixed(3),
      STATUS_LABELS[row.reason ?? row.status],
    ]);
    const lines = [
      table(["baseline row", "baseline", "current", "delta", "runs", "p", "status"], rows),
    ];
    if (comparison.skipped.length > 0) {
      lines.push(`Skipped (missing on one side): ${comparison.skipped.join(", ")}`);
    }
    const warning = oldFormatWarning(comparison);
    if (warning) {
      lines.push(warning);
    }
    lines.push(checkSummary(comparison));
    sections.push(lines.join("\n"));
  }

  return `${sections.join("\n\n")}\n`;
}

function slug(value: string): string {
  return value.replace(/[^a-zA-Z0-9.-]+/g, "-");
}

export async function writeReport(report: Report, dir = RESULTS_DIR): Promise<string> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the results dir of this module
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${report.startedAt.replaceAll(":", "")}-${slug(report.model)}.json`);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a timestamped name in the results dir
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  return file;
}

export async function readBaseline(file = BASELINE_PATH): Promise<Baseline> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the committed baseline path
  return JSON.parse(await readFile(file, "utf8")) as Baseline;
}

export function baselineFromReport(report: Report): Baseline {
  const categories: Baseline["categories"] = {};
  for (const { category, passRate, passed, runs } of report.categories) {
    categories[category] = { passRate, passed, runs };
  }
  const metrics: Baseline["metrics"] = {};
  for (const [name, passRate] of Object.entries(report.metrics) as [
    keyof Report["metrics"],
    number | null,
  ][]) {
    const counts = report.metricCounts[name];
    if (passRate !== null && counts.runs > 0) {
      metrics[name] = { passRate, passed: counts.passed, runs: counts.runs };
    }
  }
  return {
    model: report.model,
    repeat: report.repeat,
    updatedAt: report.startedAt,
    categories,
    metrics,
  };
}

export async function writeBaseline(file: string, baseline: Baseline): Promise<void> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the committed baseline path
  await writeFile(file, `${JSON.stringify(baseline, null, 2)}\n`);
}
