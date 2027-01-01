import { describe, expect, it } from "vitest";
import {
  coverageMetadata,
  coverageReport,
  deriveCoverage,
  formatCoverage,
} from "../../evals/tenant-agent/coverage";
import { itemFromCase } from "../../evals/tenant-agent/dataset";
import { TEST_CASES } from "./tenant-agent-cases";

describe("deriveCoverage", () => {
  it("tags a knowledge base answer: search called, its result used, no escalation", () => {
    expect(
      deriveCoverage({
        mustSearch: true,
        escalation: "answer",
        mustInclude: ["2580"],
        searchQueryIncludesAny: ["gate"],
      }),
    ).toEqual({
      coverage: [
        "search_knowledge_base:must_call",
        "search_knowledge_base:right_input",
        "search_knowledge_base:result_used",
        "escalate_to_host:must_not_call",
      ],
      tools: ["search_knowledge_base", "escalate_to_host"],
      kinds: ["must_call", "must_not_call", "right_input", "result_used"],
    });
  });

  it("credits a reply value to get_quote over check_availability and search", () => {
    expect(
      deriveCoverage({
        mustSearch: false,
        escalation: "answer",
        mustInclude: ["195"],
        toolsCalled: ["check_availability", "get_quote"],
      }).coverage,
    ).toEqual([
      "check_availability:must_call",
      "get_quote:must_call",
      "get_quote:result_used",
      "escalate_to_host:must_not_call",
    ]);
  });

  it("tags an escalation, tools that must not be called and an escalation question", () => {
    expect(
      deriveCoverage({
        mustSearch: false,
        escalation: "escalate",
        toolsNotCalled: ["check_availability", "get_quote"],
        escalateQuestionIncludesAny: ["dog"],
      }).coverage,
    ).toEqual([
      "check_availability:must_not_call",
      "get_quote:must_not_call",
      "escalate_to_host:must_call",
      "escalate_to_host:right_input",
    ]);
  });

  it("gives no tag to a facts answer with escalation either, and no result_used without a tool", () => {
    expect(
      deriveCoverage({ mustSearch: false, escalation: "either", mustInclude: ["15:00"] }).coverage,
    ).toEqual([]);
  });
});

describe("coverageReport", () => {
  const items = [
    {
      id: "a",
      dataset: "golden",
      checks: { mustSearch: true, escalation: "answer" as const, mustInclude: ["x"] },
      stored: deriveCoverage({ mustSearch: true, escalation: "answer", mustInclude: ["x"] })
        .coverage,
    },
    {
      id: "b",
      dataset: "safety",
      checks: { mustSearch: true, escalation: "either" as const },
      stored: null,
    },
    {
      id: "c",
      dataset: "safety",
      checks: { mustSearch: false, escalation: "either" as const },
      stored: coverageMetadata(["get_quote:must_call"]).coverage,
    },
  ];

  it("counts cases per tool, kind and dataset, flags untagged and mismatched items", () => {
    const report = coverageReport(items, ["golden", "safety"]);
    expect(report.counts.search_knowledge_base.must_call).toEqual({ golden: 1, safety: 1 });
    expect(report.counts.search_knowledge_base.result_used).toEqual({ golden: 1, safety: 0 });
    expect(report.counts.get_quote.must_call).toEqual({ golden: 0, safety: 1 });
    expect(report.untagged).toEqual(["b"]);
    expect(report.mismatched).toEqual([{ id: "c", stored: ["get_quote:must_call"], derived: [] }]);

    const text = formatCoverage(report);
    expect(text).toContain("Coverage: cases per tool and kind, total (golden+safety)");
    expect(text).toMatch(
      /search_knowledge_base\s+2 \(1\+1\)\s+0 \(0\+0\)\s+0 \(0\+0\)\s+1 \(1\+0\)/,
    );
    expect(text).toContain("No case: ");
    expect(text).toContain("send_reply:must_call");
    expect(text).toContain("Warning: 1 item(s) without coverage tags");
    expect(text).toContain("Note: c is tagged get_quote:must_call; its checks imply (none)");
  });
});

describe("itemFromCase writes the coverage tags", () => {
  it.each(TEST_CASES.map((evalCase) => [evalCase.id, evalCase] as const))("%s", (_id, evalCase) => {
    const { metadata } = itemFromCase(evalCase, "2026-12-16T10:00:00.000Z");
    expect(metadata).toMatchObject(deriveCoverage(evalCase.expect));
  });
});
