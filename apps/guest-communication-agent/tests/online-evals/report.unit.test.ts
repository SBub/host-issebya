import { describe, expect, it } from "vitest";
import {
  formatOnlineReport,
  type OnlineReportRow,
  summariseOnlineReport,
} from "@/online-evals/report";

const thresholds = { minGroundedness: 80, minScored: 10 };

function row(overrides: Partial<OnlineReportRow>): OnlineReportRow {
  return {
    tenant_id: "00000000-0000-0000-0000-00000000000a",
    tenant_name: "Tenant A",
    replies_scored: 20,
    groundedness_pass: 18,
    groundedness_fail: 2,
    groundedness_unsure: 0,
    escalation_tp: 3,
    escalation_fp: 1,
    escalation_fn: 1,
    escalation_tn: 15,
    escalation_unsure: 0,
    judge_cost_usd: "0.04",
    ...overrides,
  };
}

describe("summariseOnlineReport", () => {
  it("computes the pass rate without unsure, precision, recall and cost", () => {
    const [summary] = summariseOnlineReport(
      [row({ groundedness_pass: 9, groundedness_fail: 1, groundedness_unsure: 5 })],
      thresholds,
    );
    expect(summary).toEqual({
      tenantId: "00000000-0000-0000-0000-00000000000a",
      tenantName: "Tenant A",
      repliesScored: 20,
      groundednessRate: 90,
      groundednessUnsure: 5,
      escalationPrecision: 75,
      escalationRecall: 75,
      escalationUnsure: 0,
      judgeCostUsd: 0.04,
      belowThreshold: false,
    });
  });

  it("gives null rates on empty denominators", () => {
    const [summary] = summariseOnlineReport(
      [
        row({
          groundedness_pass: 0,
          groundedness_fail: 0,
          groundedness_unsure: 3,
          escalation_tp: 0,
          escalation_fp: 0,
          escalation_fn: 0,
        }),
      ],
      thresholds,
    );
    expect(summary).toMatchObject({
      groundednessRate: null,
      escalationPrecision: null,
      escalationRecall: null,
      belowThreshold: false,
    });
  });

  it("lists tenants under the threshold first, then by pass rate, then by name", () => {
    const summaries = summariseOnlineReport(
      [
        row({ tenant_id: "1", tenant_name: "Good", groundedness_pass: 19, groundedness_fail: 1 }),
        row({ tenant_id: "2", tenant_name: "Bad", groundedness_pass: 10, groundedness_fail: 10 }),
        row({ tenant_id: "3", tenant_name: "Ok", groundedness_pass: 17, groundedness_fail: 3 }),
        row({
          tenant_id: "4",
          tenant_name: "Few",
          replies_scored: 3,
          groundedness_pass: 1,
          groundedness_fail: 2,
        }),
        row({ tenant_id: "5", tenant_name: "Alpha", groundedness_pass: 17, groundedness_fail: 3 }),
      ],
      thresholds,
    );
    expect(summaries.map((summary) => [summary.tenantName, summary.belowThreshold])).toEqual([
      ["Bad", true],
      ["Few", false],
      ["Alpha", false],
      ["Ok", false],
      ["Good", false],
    ]);
  });

  it("never flags a tenant under the minimum number of scored replies", () => {
    const [summary] = summariseOnlineReport(
      [row({ replies_scored: 9, groundedness_pass: 0, groundedness_fail: 9 })],
      thresholds,
    );
    expect(summary?.belowThreshold).toBe(false);
  });
});

describe("formatOnlineReport", () => {
  it("prints a table with a flag, dashes for missing rates, totals and the judge versions", () => {
    const text = formatOnlineReport(
      summariseOnlineReport(
        [
          row({ tenant_name: "Bad", groundedness_pass: 5, groundedness_fail: 15 }),
          row({ tenant_id: "b", tenant_name: "Quiet", escalation_tp: 0, escalation_fp: 0 }),
        ],
        thresholds,
      ),
      { days: 7, versions: { groundedness: "g1", escalation: "e1" }, thresholds },
    );
    expect(text).toContain("last 7 day(s). Judges: groundedness g1, escalation e1.");
    expect(text).toMatch(/^!\s+Bad\s+20\s+25\.0%/m);
    expect(text).toMatch(/Quiet\s+20\s+90\.0%\s+0\s+-\s+0\.0%/);
    expect(text).toContain("Total: 40 replies scored, judge cost USD 0.0800.");
  });

  it("says so when nothing was scored", () => {
    expect(
      formatOnlineReport([], {
        days: 1,
        versions: { groundedness: "g1", escalation: "e1" },
        thresholds,
      }),
    ).toContain("No scored replies.");
  });
});
