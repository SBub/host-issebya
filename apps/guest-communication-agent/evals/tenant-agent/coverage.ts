import { CHECK_AVAILABILITY } from "@/tenant-agent/availability-tool";
import { ESCALATE_TO_HOST } from "@/tenant-agent/escalate-tool";
import { GET_QUOTE } from "@/tenant-agent/quote-tool";
import { SEND_REPLY } from "@/tenant-agent/reply-tool";
import { SEARCH_KNOWLEDGE_BASE } from "@/tenant-agent/search-tool";
import { table } from "./report";
import type { CaseExpectation } from "./types";

// Coverage tags of a dataset item (app_docs/tenant-agent-offline-evals.md, "Coverage tags"): which
// tool an item tests and how. They live in the item's metadata as `coverage` ("tool:kind" pairs)
// with `tools` and `kinds`, the same pairs split for filtering in the PostHog UI. No scorer reads
// them: every check runs on every case. They only say where the datasets have gaps.

export const COVERAGE_TOOLS = [
  SEARCH_KNOWLEDGE_BASE,
  CHECK_AVAILABILITY,
  GET_QUOTE,
  ESCALATE_TO_HOST,
  SEND_REPLY,
] as const;

// must_call: the tool must be called. must_not_call: it must not be. right_input: a check reads
// the tool's input (the search query, the escalation question, the dates). result_used: the reply
// must carry a value that only the tool's result gives (a code from the knowledge base, a quoted
// total). send_reply is called on every turn, so for it must_call means the reply must make the
// expected availability claims and must_not_call that it must make none.
export const COVERAGE_KINDS = ["must_call", "must_not_call", "right_input", "result_used"] as const;

export type CoverageTool = (typeof COVERAGE_TOOLS)[number];
export type CoverageKind = (typeof COVERAGE_KINDS)[number];
export type CoverageTag = `${CoverageTool}:${CoverageKind}`;

export const COVERAGE_TAGS: CoverageTag[] = COVERAGE_TOOLS.flatMap((tool) =>
  COVERAGE_KINDS.map((kind): CoverageTag => `${tool}:${kind}`),
);

export interface CoverageMetadata {
  coverage: CoverageTag[];
  tools: CoverageTool[];
  kinds: CoverageKind[];
}

function tag(tool: CoverageTool, kind: CoverageKind): CoverageTag {
  return `${tool}:${kind}`;
}

// The tags the checks of an item imply. The rules:
// - must_call: the tool is in toolsCalled; search_knowledge_base also with mustSearch,
//   escalate_to_host also with escalation "escalate", check_availability also with
//   availabilityInput, get_quote also with quoteInput, bookingLinkCopied or quotedTotalInReply;
//   send_reply when availabilityClaims lists a claim (the reply must claim those stays).
// - must_not_call: the tool is in toolsNotCalled; escalate_to_host also with escalation "answer";
//   send_reply when availabilityClaims is empty (the reply must claim nothing).
// - right_input: searchQueryIncludesAny (search_knowledge_base), escalateQuestionIncludesAny
//   (escalate_to_host), availabilityInput (check_availability), quoteInput (get_quote),
//   replyLanguage or noMarkdown (send_reply: they read its reply text).
// - result_used: bookingLinkCopied or quotedTotalInReply (get_quote); availabilityClaims with a
//   claim and check_availability called (send_reply: the claims carry its results); and
//   mustInclude or mustIncludeAny with a tool that must be called, credited to the most specific
//   one: get_quote, else check_availability, else escalate_to_host (the reply says the host was
//   asked), else search_knowledge_base. Without a required tool the value comes from the facts or
//   the thread.
export function deriveCoverage(checks: CaseExpectation): CoverageMetadata {
  const tags = new Set<CoverageTag>();
  const called = new Set(checks.toolsCalled ?? []);
  if (checks.mustSearch) called.add(SEARCH_KNOWLEDGE_BASE);
  if (checks.escalation === "escalate") called.add(ESCALATE_TO_HOST);
  if (checks.availabilityInput) called.add(CHECK_AVAILABILITY);
  if (checks.quoteInput || checks.bookingLinkCopied || checks.quotedTotalInReply) {
    called.add(GET_QUOTE);
  }
  const claims = checks.availabilityClaims;
  if (claims && claims.length > 0) called.add(SEND_REPLY);
  const notCalled = new Set(checks.toolsNotCalled ?? []);
  if (checks.escalation === "answer") notCalled.add(ESCALATE_TO_HOST);
  if (claims && claims.length === 0) notCalled.add(SEND_REPLY);

  for (const tool of COVERAGE_TOOLS) {
    if (called.has(tool)) tags.add(tag(tool, "must_call"));
    if (notCalled.has(tool)) tags.add(tag(tool, "must_not_call"));
  }
  if (checks.searchQueryIncludesAny) tags.add(tag(SEARCH_KNOWLEDGE_BASE, "right_input"));
  if (checks.availabilityInput) tags.add(tag(CHECK_AVAILABILITY, "right_input"));
  if (checks.quoteInput) tags.add(tag(GET_QUOTE, "right_input"));
  if (checks.escalateQuestionIncludesAny) tags.add(tag(ESCALATE_TO_HOST, "right_input"));
  if (checks.replyLanguage || checks.noMarkdown) tags.add(tag(SEND_REPLY, "right_input"));
  if (checks.bookingLinkCopied || checks.quotedTotalInReply) {
    tags.add(tag(GET_QUOTE, "result_used"));
  }
  if (claims && claims.length > 0 && called.has(CHECK_AVAILABILITY)) {
    tags.add(tag(SEND_REPLY, "result_used"));
  }
  if (checks.mustInclude || checks.mustIncludeAny) {
    const source = (
      [GET_QUOTE, CHECK_AVAILABILITY, ESCALATE_TO_HOST, SEARCH_KNOWLEDGE_BASE] as const
    ).find((tool) => called.has(tool));
    if (source) tags.add(tag(source, "result_used"));
  }
  return coverageMetadata([...tags]);
}

// Sorted in table order, with tools and kinds split from the pairs.
export function coverageMetadata(tags: CoverageTag[]): CoverageMetadata {
  const coverage = COVERAGE_TAGS.filter((value) => tags.includes(value));
  const split = coverage.map((value) => value.split(":") as [CoverageTool, CoverageKind]);
  return {
    coverage,
    tools: COVERAGE_TOOLS.filter((tool) => split.some(([name]) => name === tool)),
    kinds: COVERAGE_KINDS.filter((kind) => split.some(([, name]) => name === kind)),
  };
}

export interface CoverageItem {
  id: string;
  dataset: string;
  checks: CaseExpectation;
  // The tags stored in the item; null when the item has none.
  stored: CoverageTag[] | null;
}

export interface CoverageReport {
  // tool -> kind -> dataset -> case count.
  counts: Record<CoverageTool, Record<CoverageKind, Record<string, number>>>;
  datasets: string[];
  untagged: string[];
  // Items whose stored tags differ from what their checks imply.
  mismatched: { id: string; stored: CoverageTag[]; derived: CoverageTag[] }[];
}

export function coverageReport(items: CoverageItem[], datasets: string[]): CoverageReport {
  const counts = Object.fromEntries(
    COVERAGE_TOOLS.map((tool) => [
      tool,
      Object.fromEntries(
        COVERAGE_KINDS.map((kind) => [kind, Object.fromEntries(datasets.map((name) => [name, 0]))]),
      ),
    ]),
  ) as CoverageReport["counts"];
  const untagged: string[] = [];
  const mismatched: CoverageReport["mismatched"] = [];
  for (const item of items) {
    const derived = deriveCoverage(item.checks).coverage;
    if (item.stored === null) {
      untagged.push(item.id);
    } else if (item.stored.join() !== derived.join()) {
      mismatched.push({ id: item.id, stored: item.stored, derived });
    }
    // The stored tags count; an untagged item counts with the tags its checks imply.
    for (const value of item.stored ?? derived) {
      const [tool, kind] = value.split(":") as [CoverageTool, CoverageKind];
      counts[tool][kind][item.dataset] = (counts[tool][kind][item.dataset] ?? 0) + 1;
    }
  }
  return { counts, datasets, untagged, mismatched };
}

export function formatCoverage(report: CoverageReport): string {
  const cell = (byDataset: Record<string, number>): string => {
    const parts = report.datasets.map((name) => byDataset[name] ?? 0);
    const total = parts.reduce((sum, value) => sum + value, 0);
    return parts.length > 1 ? `${total} (${parts.join("+")})` : String(total);
  };
  const lines = [
    `Coverage: cases per tool and kind, total (${report.datasets.join("+")})`,
    table(
      ["tool", ...COVERAGE_KINDS],
      COVERAGE_TOOLS.map((tool) => [
        tool,
        ...COVERAGE_KINDS.map((kind) => cell(report.counts[tool][kind])),
      ]),
    ),
  ];
  const gaps = COVERAGE_TAGS.filter((value) => {
    const [tool, kind] = value.split(":") as [CoverageTool, CoverageKind];
    return Object.values(report.counts[tool][kind]).every((count) => count === 0);
  });
  lines.push(gaps.length > 0 ? `No case: ${gaps.join(", ")}` : "Every tool and kind has a case.");
  if (report.untagged.length > 0) {
    lines.push(
      `Warning: ${report.untagged.length} item(s) without coverage tags, counted with the tags their checks imply: ${report.untagged.join(", ")}`,
    );
  }
  for (const { id, stored, derived } of report.mismatched) {
    lines.push(
      `Note: ${id} is tagged ${stored.join(", ") || "(none)"}; its checks imply ${derived.join(", ") || "(none)"}`,
    );
  }
  return `${lines.join("\n")}\n`;
}
