import { describe, expect, it } from "vitest";
import { parseUsageArgs, USAGE_USAGE } from "./admin-usage-args";
import { formatUsageTable, PLAN_PRICE_USD, summarizeUsage } from "./admin-usage-report";

describe("parseUsageArgs", () => {
  it("parses --month into the period start and the UTC month bounds", () => {
    expect(parseUsageArgs(["--month", "2026-12"])).toEqual({
      periodStart: "2026-12-01",
      from: "2026-12-01T00:00:00.000Z",
      to: "2027-01-01T00:00:00.000Z",
    });
  });

  it.each([[[]], [["--month"]], [["--tenant", "2026-12"]], [["--month", "2026-12", "x"]]])(
    "refuses %j with the usage line",
    (argv) => {
      expect(() => parseUsageArgs(argv)).toThrow(USAGE_USAGE);
    },
  );

  it.each(["2026-13", "2026-00", "2026-1", "12-2026", "abcd-ef"])("refuses month %s", (month) => {
    expect(() => parseUsageArgs(["--month", month])).toThrow(/--month must be a month/);
  });
});

describe("summarizeUsage", () => {
  const tenants = [
    { id: "a", name: "Tenant A", plan: "pro" },
    { id: "b", name: "Tenant B", plan: "free" },
  ];

  it("counts charged replies and calls per tenant and subtracts cost from the plan price", () => {
    const rows = summarizeUsage(
      tenants,
      [{ tenant_id: "a" }, { tenant_id: "a" }],
      [
        { tenant_id: "a", cost_usd: 0.5 },
        { tenant_id: "a", cost_usd: null },
        { tenant_id: "a", cost_usd: "0.25" },
        { tenant_id: "b", cost_usd: 0.1 },
      ],
    );
    expect(rows).toEqual([
      {
        tenant: "Tenant A",
        plan: "pro",
        repliesCharged: 2,
        llmCalls: 3,
        costUsd: 0.75,
        marginUsd: PLAN_PRICE_USD.pro - 0.75,
      },
      {
        tenant: "Tenant B",
        plan: "free",
        repliesCharged: 0,
        llmCalls: 1,
        costUsd: 0.1,
        marginUsd: -0.1,
      },
    ]);
  });

  it("leaves eval_judge calls out of a tenant's calls, cost and margin", () => {
    const charged = [{ tenant_id: "a" }];
    const calls = [{ tenant_id: "a", cost_usd: 0.5, purpose: "guest_reply" }];
    const withJudge = summarizeUsage(tenants, charged, [
      ...calls,
      { tenant_id: "a", cost_usd: 0.2, purpose: "eval_judge" },
    ]);
    expect(withJudge).toEqual(summarizeUsage(tenants, charged, calls));
    expect(withJudge[0]).toMatchObject({ llmCalls: 1, costUsd: 0.5 });
  });

  it("formats one aligned line per tenant under a header", () => {
    const table = formatUsageTable(summarizeUsage(tenants, [], []));
    const lines = table.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(
      /^tenant\s+plan\s+replies charged\s+llm calls\s+cost USD\s+margin USD$/,
    );
    expect(lines[1]).toContain("0.0000");
  });
});
