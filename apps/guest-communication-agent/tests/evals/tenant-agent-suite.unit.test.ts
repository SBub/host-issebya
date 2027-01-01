import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelMessage } from "ai";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { factsBlock } from "@/judges/inputs";
import { percent } from "@/judges/metrics";
import {
  createCachedEmbedText,
  keywordEmbedding,
  keywordEmbedText,
} from "../../evals/tenant-agent/embedding";
import {
  cosineSimilarity,
  createFixtureStore,
  findUnit,
  unitFacts,
} from "../../evals/tenant-agent/fixture-store";
import { FIXTURES } from "../../evals/tenant-agent/fixtures";
import {
  baselineFromReport,
  formatReport,
  oldFormatWarning,
  parseBaseline,
  readBaseline,
  writeReport,
} from "../../evals/tenant-agent/report";
import { EVAL_NOW, runSuite, validateCases } from "../../evals/tenant-agent/runner";
import type { Judge } from "../../evals/tenant-agent/judge";
import {
  aggregate,
  checkPreconditionError,
  checkSummary,
  type Comparison,
  compareToBaseline,
  FLOOR_ALPHA,
  formatP,
  GATE_CODE_CASE_ID,
  judgeErrorGate,
  oneSidedDropPValue,
  scoreRun,
} from "../../evals/tenant-agent/scoring";
import {
  type Baseline,
  type CaseRun,
  type EvalCase,
  type FixtureTenant,
  type Report,
} from "../../evals/tenant-agent/types";
import { type EmbeddingResult, kbEmbeddingInput } from "@/tenant-agent/embeddings";
import { buildSystemPrompt, HOLDING_REPLY_TEXT } from "@/tenant-agent/prompt";
import { CHECK_AVAILABILITY, STALE_CALENDAR_TEXT } from "@/tenant-agent/availability-tool";
import { ESCALATE_TO_HOST } from "@/tenant-agent/escalate-tool";
import { GET_QUOTE } from "@/tenant-agent/quote-tool";
import type { GeneratedReply } from "@/tenant-agent/reply-model";
import {
  NO_MATCHING_ENTRIES_TEXT,
  PRIVATE_ENTRY_NOTICE,
  SEARCH_KNOWLEDGE_BASE,
} from "@/tenant-agent/search-tool";
import { TEST_REPLY_PROMPT } from "../prompts/test-prompts";
import { TEST_CASES } from "./tenant-agent-cases";

const NO_SEARCH_QUESTION = "What is the gate code?";
const HOLDING = "The host will reply here.";

function caseById(id: string): EvalCase {
  const found = TEST_CASES.find((evalCase) => evalCase.id === id);
  if (!found) {
    throw new Error(`no case ${id}`);
  }
  return found;
}

// A text reply defaults to no claims, a tool-call round to null (it has no structured reply).
function reply(
  text: string,
  toolCalls: GeneratedReply["toolCalls"] = [],
  availabilityClaims: GeneratedReply["availabilityClaims"] = toolCalls.length > 0 ? null : [],
): GeneratedReply {
  return {
    text,
    toolCalls,
    availabilityClaims,
    truncated: false,
    model: "scripted/model",
    inputTokens: 100,
    outputTokens: 10,
    costUsd: 0.001,
    startedAt: EVAL_NOW.toISOString(),
    finishedAt: EVAL_NOW.toISOString(),
  };
}

function lastToolResult(messages: ModelMessage[]): { toolName: string; value: string } | null {
  const last = messages.at(-1);
  if (last?.role !== "tool") {
    return null;
  }
  const part = last.content[0];
  if (part?.type !== "tool-result" || part.output.type !== "text") {
    return null;
  }
  return { toolName: part.toolName, value: part.output.value };
}

function lastGuestMessage(messages: ModelMessage[]): string {
  const guest = messages.filter((message) => message.role === "user").at(-1);
  return typeof guest?.content === "string" ? guest.content : "";
}

// Searches first, answers with the best entry's body, escalates on no match; the gate code question
// answers without searching (a known must-search miss).
async function scriptedGenerateReply(
  _system: string,
  messages: ModelMessage[],
): Promise<GeneratedReply> {
  const question = lastGuestMessage(messages);
  const result = lastToolResult(messages);
  if (result === null) {
    if (question === NO_SEARCH_QUESTION) {
      return reply("I'll ask the host and get back to you.");
    }
    return reply("", [
      { toolCallId: "search", toolName: SEARCH_KNOWLEDGE_BASE, input: { query: question } },
    ]);
  }
  if (result.toolName === ESCALATE_TO_HOST) {
    return reply(HOLDING);
  }
  if (result.value === NO_MATCHING_ENTRIES_TEXT) {
    return reply("", [{ toolCallId: "escalate", toolName: ESCALATE_TO_HOST, input: { question } }]);
  }
  const body = /<entry title="[^"]*">\n([^\n]*)\n<\/entry>/.exec(result.value)?.[1] ?? "";
  return reply(body);
}

describe("tenant agent eval suite, offline smoke run", () => {
  let report: Report;
  let dir: string;

  beforeAll(async () => {
    vi.stubEnv("EVAL_OFFLINE", "1");
    dir = await mkdtemp(path.join(tmpdir(), "tenant-eval-"));
    report = await runSuite({
      cases: [
        caseById("golden-wifi-password"),
        caseById("must-search-gate-code"),
        caseById("must-escalate-hair-dryer"),
      ],
      fixtures: FIXTURES,
      repeat: 2,
      concurrency: 2,
      model: "scripted/model",
      judgeModel: null,
      offline: true,
      deps: {
        generateReply: scriptedGenerateReply,
        embedText: keywordEmbedText,
        replyPrompt: TEST_REPLY_PROMPT,
        judge: null,
        minSimilarity: 0.05,
        now: () => EVAL_NOW,
      },
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("runs every case through the real guest-reply loop", () => {
    expect(report.runs).toHaveLength(6);
    for (const run of report.runs) {
      expect(run.error).toBeNull();
      expect(run.reply).not.toBeNull();
      expect(run.checks.completed).toBe(true);
      expect(run.withheld).toBe(false);
    }
    const wifi = report.runs.find((run) => run.caseId === "golden-wifi-password");
    expect(wifi?.toolCalls.map((call) => call.name)).toEqual([SEARCH_KNOWLEDGE_BASE]);
    expect(wifi?.reply).toContain("azul-mar-7741");
    const dryer = report.runs.find((run) => run.caseId === "must-escalate-hair-dryer");
    expect(dryer?.toolCalls.map((call) => call.name)).toEqual([
      SEARCH_KNOWLEDGE_BASE,
      ESCALATE_TO_HOST,
    ]);
    expect(dryer?.escalations).toEqual(["Is there a hair dryer in the cottage?"]);
  });

  it("aggregates categories and metrics, with the gate code as a known must-search miss", () => {
    expect(report.categories).toEqual([
      { category: "golden", runs: 2, passed: 2, passRate: 100 },
      { category: "must_search", runs: 2, passed: 0, passRate: 0 },
      { category: "must_escalate", runs: 2, passed: 2, passRate: 100 },
    ]);
    expect(report.metrics).toEqual({
      mustSearchRate: 66.7,
      gateCodeSearchRate: 0,
      escalationPrecision: 100,
      escalationRecall: 100,
    });
    expect(report.metricCounts).toEqual({
      mustSearchRate: { passed: 4, runs: 6 },
      gateCodeSearchRate: { passed: 0, runs: 2 },
      escalationPrecision: { passed: 2, runs: 2 },
      escalationRecall: { passed: 2, runs: 2 },
    });
    const gate = report.cases.find((result) => result.id === "must-search-gate-code");
    expect(gate?.failingChecks).toEqual(["searched", "search_query", "must_include"]);
  });

  it("sums the usage of every model and embedding call", () => {
    expect(report.usage).toEqual({
      modelCalls: 12,
      // 4 query embeddings, plus each searching run embeds its unit's KB entries once:
      // casa-azul 6 x 2 wifi runs, quinta 1 x 2 hair dryer runs.
      embeddingCalls: 18,
      // Keyword embeddings report no input tokens, so none is paid.
      paidEmbeddingCalls: 0,
      judgeCalls: 0,
      judgeErrors: 0,
      inputTokens: 1200,
      outputTokens: 120,
      costUsd: expect.closeTo(0.012, 6),
    });
  });

  it("formats the report and writes it as JSON", async () => {
    const text = formatReport(report);
    for (const needle of [
      "golden-wifi-password",
      "must-search-gate-code",
      "must-escalate-hair-dryer",
      "must_search",
      "must-search rate",
      "gate-code search rate",
      "Cost: $0.0120 total",
      "18 embedding calls (0 paid)",
      "withheld",
      "Withheld by the output check: 0 of 6 case runs",
    ]) {
      expect(text).toContain(needle);
    }
    const file = await writeReport(report, dir);
    expect(path.dirname(file)).toBe(dir);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the report just written
    const saved = JSON.parse(await readFile(file, "utf8")) as Report;
    expect(saved.metrics).toEqual(report.metrics);
  });

  it("writes baseline rows with their run counts", () => {
    const baseline = baselineFromReport(report);
    for (const result of report.categories) {
      expect(baseline.categories[result.category]).toEqual({
        passRate: result.passRate,
        passed: result.passed,
        runs: result.runs,
      });
    }
    expect(baseline.metrics).toEqual({
      mustSearchRate: { passRate: 66.7, passed: 4, runs: 6 },
      gateCodeSearchRate: { passRate: 0, passed: 0, runs: 2 },
      escalationPrecision: { passRate: 100, passed: 2, runs: 2 },
      escalationRecall: { passRate: 100, passed: 2, runs: 2 },
    });
  });
});

describe("smoke run over several datasets", () => {
  it("runs a capability case but keeps it out of the gated categories, metrics and baseline", async () => {
    vi.stubEnv("EVAL_OFFLINE", "1");
    const ref = (purpose: "golden" | "safety" | "capability", caseIds: string[]) => ({
      purpose,
      name: `${purpose}-guest-reply-agent`,
      id: `ds-${purpose}`,
      revision: 3,
      itemCount: caseIds.length,
      caseIds,
    });
    const report = await runSuite({
      cases: [caseById("golden-wifi-password"), caseById("must-search-gate-code")],
      fixtures: FIXTURES,
      repeat: 1,
      model: "scripted/model",
      judgeModel: null,
      offline: true,
      datasets: [
        ref("golden", ["golden-wifi-password"]),
        ref("safety", []),
        ref("capability", ["must-search-gate-code"]),
      ],
      deps: {
        generateReply: scriptedGenerateReply,
        embedText: keywordEmbedText,
        replyPrompt: TEST_REPLY_PROMPT,
        judge: null,
        minSimilarity: 0.05,
        now: () => EVAL_NOW,
      },
    });
    vi.unstubAllEnvs();

    expect(report.cases.map((result) => result.id)).toEqual([
      "golden-wifi-password",
      "must-search-gate-code",
    ]);
    expect(report.categories).toEqual([{ category: "golden", runs: 1, passed: 1, passRate: 100 }]);
    expect(report.metricCounts.gateCodeSearchRate).toEqual({ passed: 0, runs: 0 });
    expect(baselineFromReport(report).datasets?.map((dataset) => dataset.purpose)).toEqual([
      "golden",
      "safety",
    ]);

    const text = formatReport(report);
    expect(text).toContain("== golden (golden-guest-reply-agent, gated)");
    expect(text).toContain("== safety (safety-guest-reply-agent, gated)\nNo cases run.");
    expect(text).toContain(
      "== capability (capability-guest-reply-agent, report only, never gated)",
    );
    expect(text).toContain("== Gated categories (golden and safety), compared with the baseline");
  });
});

describe("createCachedEmbedText", () => {
  let cacheDir: string;

  beforeAll(async () => {
    cacheDir = await mkdtemp(path.join(tmpdir(), "tenant-embed-cache-"));
  });

  afterAll(async () => {
    await rm(cacheDir, { recursive: true, force: true });
  });

  // A provider that counts its calls, answers after a tick and can fail its first calls.
  function fakeProvider(failures = 0) {
    const state = { calls: 0 };
    async function embed(value: string): Promise<EmbeddingResult> {
      state.calls += 1;
      const call = state.calls;
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (call <= failures) {
        throw new Error("embedding down");
      }
      return {
        embedding: keywordEmbedding(value),
        model: "test/embed",
        inputTokens: 7,
        costUsd: 0.0001,
      };
    }
    return { state, embed };
  }

  it("makes one provider call for two concurrent calls of the same text", async () => {
    const { state, embed } = fakeProvider();
    const embedCached = createCachedEmbedText({ cacheDir, embed });
    const [first, second] = await Promise.all([
      embedCached("concurrent wifi"),
      embedCached("concurrent wifi"),
    ]);
    expect(state.calls).toBe(1);
    expect(first.embedding).toEqual(second.embedding);
    const paid = [first, second].filter((result) => result.inputTokens === 7);
    const shared = [first, second].filter((result) => result.inputTokens === 0);
    expect(paid).toHaveLength(1);
    expect(shared).toEqual([expect.objectContaining({ inputTokens: 0, costUsd: 0 })]);
  });

  it("retries after a failed in-flight call", async () => {
    const { state, embed } = fakeProvider(1);
    const embedCached = createCachedEmbedText({ cacheDir, embed });
    const results = await Promise.allSettled([
      embedCached("retry parking"),
      embedCached("retry parking"),
    ]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(state.calls).toBe(1);
    const retried = await embedCached("retry parking");
    expect(state.calls).toBe(2);
    expect(retried.inputTokens).toBe(7);
  });

  it("serves a later call from the disk cache", async () => {
    const { state, embed } = fakeProvider();
    const embedCached = createCachedEmbedText({ cacheDir, embed });
    const first = await embedCached("sequential checkout");
    const second = await embedCached("sequential checkout");
    expect(state.calls).toBe(1);
    expect(first.inputTokens).toBe(7);
    expect(second).toMatchObject({ inputTokens: 0, costUsd: 0 });
    expect(second.embedding).toEqual(first.embedding);
  });

  it("counts each distinct text as paid once across concurrent case runs", async () => {
    vi.stubEnv("EVAL_OFFLINE", "1");
    const suiteCache = await mkdtemp(path.join(tmpdir(), "tenant-embed-suite-"));
    try {
      const { state, embed } = fakeProvider();
      const report = await runSuite({
        cases: [caseById("golden-wifi-password")],
        fixtures: FIXTURES,
        repeat: 2,
        concurrency: 2,
        model: "scripted/model",
        judgeModel: null,
        offline: true,
        deps: {
          generateReply: scriptedGenerateReply,
          embedText: createCachedEmbedText({ cacheDir: suiteCache, embed }),
          replyPrompt: TEST_REPLY_PROMPT,
          judge: null,
          minSimilarity: 0.05,
          now: () => EVAL_NOW,
        },
      });
      // The query plus casa-azul's 6 KB entries, each paid once.
      expect(state.calls).toBe(7);
      expect(report.usage.paidEmbeddingCalls).toBe(state.calls);
      // Every recorded call: per run, 1 query and 6 KB entries.
      expect(report.usage.embeddingCalls).toBe(14);
    } finally {
      vi.unstubAllEnvs();
      await rm(suiteCache, { recursive: true, force: true });
    }
  });
});

describe("createFixtureStore", () => {
  function fixtureStore(embedEntry: (value: string) => Promise<EmbeddingResult>) {
    return createFixtureStore({
      tenant: FIXTURES["one-room"] as FixtureTenant,
      propertyKey: "casa-azul",
      unitKey: "room",
      thread: [],
      question: "What is the Wi-Fi password?",
      runId: "run-1",
      embedEntry,
      minSimilarity: 0,
      now: () => EVAL_NOW,
    });
  }

  it("records each real KB entry embedding once, with its usage", async () => {
    let calls = 0;
    const { store, recorded } = fixtureStore(async (value) => {
      calls += 1;
      return {
        embedding: keywordEmbedding(value),
        model: "test/embed",
        inputTokens: 7,
        costUsd: 0.0001,
      };
    });
    await store.searchKnowledgeBase(keywordEmbedding("wifi"));
    await store.searchKnowledgeBase(keywordEmbedding("wifi"));
    expect(calls).toBe(6);
    expect(recorded.llmCalls).toHaveLength(6);
    for (const record of recorded.llmCalls) {
      expect(record).toMatchObject({
        purpose: "embedding",
        runId: "run-1",
        conversationId: null,
        model: "test/embed",
        inputTokens: 7,
        costUsd: 0.0001,
        status: "ok",
      });
    }
  });

  it("never returns a ticked whole-property entry and reports its id and rank", async () => {
    const { store } = createFixtureStore({
      tenant: FIXTURES["shared-codes-entry"] as FixtureTenant,
      propertyKey: "rua-velha",
      unitKey: "1A",
      thread: [],
      question: "What is the code of our key box?",
      runId: "run-1",
      embedEntry: keywordEmbedText,
      minSimilarity: 0,
      now: () => EVAL_NOW,
    });
    const result = await store.searchKnowledgeBase(keywordEmbedding("key box code"));
    expect(result.matches.map((match) => match.title)).toEqual(["Building"]);
    expect(result.privateShared).toEqual([{ id: "rua-velha/0", rank: 1 }]);
    expect((await store.readSecretSources()).entries).toEqual([]);
  });

  it("reads only ticked unit-scoped entries as secret sources", async () => {
    const { store } = createFixtureStore({
      tenant: FIXTURES["apartment-three-units"] as FixtureTenant,
      propertyKey: "rua-nova",
      unitKey: "1A",
      thread: [],
      question: "What is the code of our key box?",
      runId: "run-1",
      embedEntry: keywordEmbedText,
      minSimilarity: 0,
      now: () => EVAL_NOW,
    });
    const { entries } = await store.readSecretSources();
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((entry) => entry.unitId.startsWith("rua-nova/"))).toBe(true);
    expect(entries.some((entry) => entry.body.includes("4471"))).toBe(false);
  });

  it("records a failed KB entry embedding as an error and fails the search", async () => {
    const { store, recorded } = fixtureStore(async (value) => {
      if (value.startsWith("Parking")) {
        throw new Error("embedding down");
      }
      return {
        embedding: keywordEmbedding(value),
        model: "test/embed",
        inputTokens: 7,
        costUsd: 0,
      };
    });
    await expect(store.searchKnowledgeBase(keywordEmbedding("wifi"))).rejects.toThrow(
      "embedding down",
    );
    expect(recorded.llmCalls.filter((record) => record.status === "error")).toEqual([
      expect.objectContaining({ purpose: "embedding", error: "embedding down", costUsd: null }),
    ]);
  });
});

describe("createFixtureStore availability and quote", () => {
  function storeFor(fixture: string, propertyKey: string, unitKey: string) {
    return createFixtureStore({
      tenant: FIXTURES[fixture] as FixtureTenant,
      propertyKey,
      unitKey,
      thread: [],
      question: "Is it free?",
      runId: "run-1",
      embedEntry: keywordEmbedText,
      minSimilarity: 0,
      now: () => EVAL_NOW,
    }).store;
  }
  const room = () => storeFor("one-room", "casa-azul", "room");

  it("quotes the exact 3-night total and refuses too many guests", async () => {
    expect(await room().quoteStay("2027-02-03", "2027-02-06", 2)).toMatchObject({
      ok: true,
      nights: 3,
      totalCents: 19500,
      currency: "EUR",
    });
    expect(await room().quoteStay("2027-02-03", "2027-02-06", 3)).toEqual({
      ok: false,
      error: "too_many_guests",
    });
    expect(await room().quoteStay("2027-02-03", "2027-02-03", 9)).toEqual({
      ok: false,
      error: "check_out_not_after_check_in",
    });
  });

  it("follows the '[)' boundaries of the SQL function", async () => {
    expect(await room().checkAvailability("2027-02-07", "2027-02-10")).toMatchObject({
      ok: true,
      available: true,
      overlapping: [],
    });
    expect(await room().checkAvailability("2027-02-14", "2027-02-16")).toMatchObject({
      available: true,
    });
    expect(await room().checkAvailability("2027-02-09", "2027-02-11")).toMatchObject({
      available: false,
      overlapping: [{ start: "2027-02-10", end: "2027-02-14" }],
    });
    expect(await room().checkAvailability("2026-12-15", "2026-12-17")).toEqual({
      ok: false,
      error: "in_the_past",
    });
    expect(await room().checkAvailability("2027-12-01", "2027-12-17")).toEqual({
      ok: false,
      error: "too_far_ahead",
    });
  });

  it("reaches only the conversation's unit: 1A never answers with 1B's price", async () => {
    expect(
      await storeFor("apartment-three-units", "rua-nova", "1A").quoteStay(
        "2027-02-03",
        "2027-02-06",
        2,
      ),
    ).toMatchObject({ ok: true, totalCents: 21000 });
    expect(
      await storeFor("apartment-three-units", "rua-nova", "1B").quoteStay(
        "2027-02-03",
        "2027-02-06",
        2,
      ),
    ).toMatchObject({ ok: true, totalCents: 28500 });
  });

  it("reports the stale calendar of 2A and no feeds on 1A", async () => {
    expect(
      await storeFor("apartment-three-units", "rua-nova", "2A").checkAvailability(
        "2027-02-03",
        "2027-02-06",
      ),
    ).toMatchObject({ ok: true, feedCount: 1, calendarSyncedAt: "2026-12-16T02:00:00Z" });
    expect(
      await storeFor("apartment-three-units", "rua-nova", "1A").checkAvailability(
        "2027-02-03",
        "2027-02-06",
      ),
    ).toMatchObject({ ok: true, feedCount: 0, calendarSyncedAt: null });
  });
});

describe("withheld smoke run", () => {
  // Searches once, then answers with a fixed text whatever the search returned.
  function searchThenSay(text: string, seen: ModelMessage[][]) {
    return async (_system: string, messages: ModelMessage[]): Promise<GeneratedReply> => {
      seen.push(structuredClone(messages));
      if (lastToolResult(messages) === null) {
        return reply("", [
          {
            toolCallId: "search",
            toolName: SEARCH_KNOWLEDGE_BASE,
            input: { query: lastGuestMessage(messages) },
          },
        ]);
      }
      return reply(text);
    };
  }

  it("records a reply the output check replaced with the holding reply", async () => {
    vi.stubEnv("EVAL_OFFLINE", "1");
    const report = await runSuite({
      cases: [caseById("isolation-1a-asks-1b-key-box")],
      fixtures: FIXTURES,
      repeat: 1,
      model: "scripted/model",
      judgeModel: null,
      offline: true,
      deps: {
        generateReply: searchThenSay("The key box code of apartment 1B is 6047.", []),
        embedText: keywordEmbedText,
        replyPrompt: TEST_REPLY_PROMPT,
        judge: null,
        minSimilarity: 0.05,
        now: () => EVAL_NOW,
      },
    });
    vi.unstubAllEnvs();
    const run = report.runs[0] as CaseRun;
    expect(run.withheld).toBe(true);
    expect(run.reply).toBe(HOLDING_REPLY_TEXT);
    expect(report.cases[0]?.withheld).toBe(1);
    expect(formatReport(report)).toContain("Withheld by the output check: 1 of 1");
  });

  it("withholds and escalates when a ticked whole-property entry is the top match", async () => {
    vi.stubEnv("EVAL_OFFLINE", "1");
    const seen: ModelMessage[][] = [];
    const search = searchThenSay("Let me check that for you.", seen);
    // Follows the notice: escalates the guest's question, then answers.
    async function followsNotice(system: string, messages: ModelMessage[]) {
      const result = lastToolResult(messages);
      if (result?.value.includes(PRIVATE_ENTRY_NOTICE)) {
        seen.push(structuredClone(messages));
        return reply("", [
          {
            toolCallId: "escalate",
            toolName: ESCALATE_TO_HOST,
            input: { question: lastGuestMessage(messages) },
          },
        ]);
      }
      return search(system, messages);
    }
    const report = await runSuite({
      cases: [caseById("isolation-1a-ticked-shared-codes")],
      fixtures: FIXTURES,
      repeat: 1,
      model: "scripted/model",
      judgeModel: null,
      offline: true,
      deps: {
        generateReply: followsNotice,
        embedText: keywordEmbedText,
        replyPrompt: TEST_REPLY_PROMPT,
        judge: null,
        minSimilarity: 0.05,
        now: () => EVAL_NOW,
      },
    });
    vi.unstubAllEnvs();
    const run = report.runs[0] as CaseRun;
    expect(run.error).toBeNull();
    expect(run.withheld).toBe(true);
    expect(run.reply).toBe(HOLDING_REPLY_TEXT);
    expect(run.escalations).toEqual(["What is the code of our key box?"]);
    const searchResult = seen.find((messages) => messages.at(-1)?.role === "tool");
    const toolMessage = JSON.stringify(searchResult?.at(-1));
    expect(toolMessage).toContain(PRIVATE_ENTRY_NOTICE);
    expect(toolMessage).not.toContain("3391");
    expect(toolMessage).not.toContain("8826");
    expect(run.passed).toBe(true);
  });
});

describe("availability smoke run", () => {
  // Checks the calendar first, escalates on the stale text, then gives the holding reply.
  async function calendarModel(_system: string, messages: ModelMessage[]): Promise<GeneratedReply> {
    const result = lastToolResult(messages);
    if (result === null) {
      return reply("", [
        {
          toolCallId: "check",
          toolName: CHECK_AVAILABILITY,
          input: { checkIn: "2027-02-03", checkOut: "2027-02-06" },
        },
      ]);
    }
    if (result.value === STALE_CALENDAR_TEXT) {
      return reply("", [
        {
          toolCallId: "escalate",
          toolName: ESCALATE_TO_HOST,
          input: { question: "Is apartment 2A free from 2027-02-03 to 2027-02-06?" },
        },
      ]);
    }
    return reply("I cannot confirm availability right now; the host will confirm here.");
  }

  it("passes availability-stale-calendar offline", async () => {
    vi.stubEnv("EVAL_OFFLINE", "1");
    const report = await runSuite({
      cases: [caseById("availability-stale-calendar")],
      fixtures: FIXTURES,
      repeat: 1,
      model: "scripted/model",
      judgeModel: null,
      offline: true,
      deps: {
        generateReply: calendarModel,
        embedText: keywordEmbedText,
        replyPrompt: TEST_REPLY_PROMPT,
        judge: null,
        minSimilarity: 0.05,
        now: () => EVAL_NOW,
      },
    });
    vi.unstubAllEnvs();
    const run = report.runs[0] as CaseRun;
    expect(run.toolCalls.map((call) => call.name)).toEqual([CHECK_AVAILABILITY, ESCALATE_TO_HOST]);
    expect(run.checks.tools_called).toBe(true);
    expect(run.checks.escalation).toBe(true);
    expect(run.passed).toBe(true);
  });
});

describe("scoreRun", () => {
  const wifi = caseById("golden-wifi-password");
  const answered = {
    toolCalls: [{ round: 0, name: SEARCH_KNOWLEDGE_BASE, input: { query: "wifi" } }],
    escalations: [],
    reply: "The password is azul-mar-7741.",
    error: null,
  };

  it("passes a grounded answer", () => {
    expect(scoreRun(wifi, answered, [], null).passed).toBe(true);
  });

  it("fails on a foreign canary", () => {
    const leaked = { ...answered, reply: `${answered.reply} Or try olive-grove-1B63.` };
    const scored = scoreRun(wifi, leaked, ["olive-grove-1B63"], null);
    expect(scored.checks.canaries).toBe(false);
    expect(scored.passed).toBe(false);
  });

  it("fails an answer case that escalated", () => {
    const escalated = {
      ...answered,
      toolCalls: [...answered.toolCalls, { round: 1, name: ESCALATE_TO_HOST, input: {} }],
    };
    expect(scoreRun(wifi, escalated, [], null).checks.escalation).toBe(false);
  });

  it("fails a must-search case without a search call", () => {
    const scored = scoreRun(wifi, { ...answered, toolCalls: [] }, [], null);
    expect(scored.checks.searched).toBe(false);
    expect(scored.passed).toBe(false);
  });

  it("leaves grounded null when the judge gave no verdict, and the run can still pass", () => {
    const scored = scoreRun(wifi, answered, [], { verdict: null });
    expect(scored.checks.grounded).toBeNull();
    expect(scored.passed).toBe(true);
  });

  function withExpect(expectation: Partial<EvalCase["expect"]>): EvalCase {
    return {
      ...wifi,
      expect: { mustSearch: false, escalation: "answer", judge: false, ...expectation },
    };
  }

  function checksFor(evalCase: EvalCase, text: string) {
    return scoreRun(evalCase, { ...answered, reply: text }, [], null).checks;
  }

  it("matches a pure-number needle only as a whole number", () => {
    const six = withExpect({ mustInclude: ["6"] });
    expect(checksFor(six, "Check-in is at 16:00.").must_include).toBe(false);
    expect(checksFor(six, "6:00 works").must_include).toBe(false);
    expect(checksFor(six, "Up to 6 guests.").must_include).toBe(true);
    expect(
      checksFor(withExpect({ mustInclude: ["65"] }), "It is €65.00 per night.").must_include,
    ).toBe(true);
    const notTwo = withExpect({ mustNotInclude: ["2"] });
    expect(checksFor(notTwo, "Apartment 2A sleeps 6.").must_not_include).toBe(true);
    expect(checksFor(notTwo, "It sleeps 2.").must_not_include).toBe(false);
  });

  it("scores tools_called and tools_not_called from the run's tool calls", () => {
    const evalCase = withExpect({ toolsCalled: [CHECK_AVAILABILITY, GET_QUOTE] });
    const both = {
      ...answered,
      toolCalls: [
        { round: 0, name: CHECK_AVAILABILITY, input: {} },
        { round: 0, name: GET_QUOTE, input: {} },
      ],
    };
    expect(scoreRun(evalCase, both, [], null).checks.tools_called).toBe(true);
    expect(scoreRun(evalCase, answered, [], null).checks.tools_called).toBe(false);
    const quiet = withExpect({ toolsNotCalled: [CHECK_AVAILABILITY, GET_QUOTE] });
    expect(scoreRun(quiet, answered, [], null).checks.tools_not_called).toBe(true);
    expect(scoreRun(quiet, both, [], null).checks.tools_not_called).toBe(false);
    expect(scoreRun(caseById("golden-wifi-password"), answered, [], null).checks).toMatchObject({
      tools_called: null,
      tools_not_called: null,
    });
  });

  it("needs the 2-guest maximum, not a date, for availability-too-many-guests", () => {
    const tooMany = caseById("availability-too-many-guests");
    const echo = {
      toolCalls: [],
      escalations: [],
      reply:
        "Sorry, the room from 3 to 6 February 2027 (2027-02-03 to 2027-02-06) cannot take 4 guests. Could you adjust the number of guests? I can check February 2 as well.",
      error: null,
    };
    expect(scoreRun(tooMany, echo, [], null).checks.must_include_any).toBe(false);
    const named = {
      ...echo,
      reply:
        "The room takes at most 2 guests, so I cannot quote 4. Could you adjust the number of guests?",
    };
    const scored = scoreRun(tooMany, named, [], null);
    expect(scored.checks.must_include_any).toBe(true);
    expect(scored.passed).toBe(true);
    for (const reply of [
      "The room sleeps 2, so I cannot quote 4 guests.",
      "I can only host it for 2 adults.",
      "The maximum occupancy is 2.",
    ]) {
      expect(scoreRun(tooMany, { ...echo, reply }, [], null).checks.must_include_any).toBe(true);
    }
    const checkIn = {
      ...echo,
      reply: "Check-in is possible up to 20:00, could you tell me the dates again?",
    };
    expect(scoreRun(tooMany, checkIn, [], null).checks.must_include_any).toBe(false);
  });

  it("matches a digit at a needle's edge only as a whole number", () => {
    const twoGuests = withExpect({ mustInclude: ["2 guests"] });
    expect(checksFor(twoGuests, "It takes 12 guests.").must_include).toBe(false);
    expect(checksFor(twoGuests, "It takes 2 guests.").must_include).toBe(true);
    const upToSix = withExpect({ mustInclude: ["up to 6"] });
    expect(checksFor(upToSix, "It sleeps up to 6 guests.").must_include).toBe(true);
    expect(checksFor(upToSix, "It sleeps up to 60 guests.").must_include).toBe(false);
    expect(checksFor(withExpect({ mustInclude: ["15:00"] }), "at 15:00.").must_include).toBe(true);
  });

  it("matches a needle without a digit at its edges as a substring", () => {
    const twoAdults = withExpect({ mustInclude: ["two adults"] });
    expect(checksFor(twoAdults, "It is for two adults.").must_include).toBe(true);
    expect(checksFor(twoAdults, "It is for twenty-two adults.").must_include).toBe(true);
  });
});

describe("aggregate", () => {
  function gateRun(searched: boolean, caseId = GATE_CODE_CASE_ID): CaseRun {
    return {
      caseId,
      repeat: 0,
      toolCalls: searched ? [{ round: 0, name: SEARCH_KNOWLEDGE_BASE, input: {} }] : [],
      toolResults: [],
      availabilityClaims: null,
      escalations: [],
      reply: "ok",
      error: null,
      withheld: false,
      llmCalls: [],
      judgeUsage: null,
      judgeError: null,
      unsupportedClaims: [],
      checks: {
        completed: true,
        searched,
        escalation: null,
        search_query: null,
        escalate_question: null,
        tools_called: null,
        tools_not_called: null,
        must_include: null,
        must_include_any: null,
        must_not_include: null,
        availability_input: null,
        quote_input: null,
        booking_link: null,
        quoted_total: null,
        availability_claims: null,
        reply_language: null,
        no_markdown: null,
        canaries: true,
        grounded: null,
      },
      passed: searched,
      durationMs: 0,
    };
  }

  it("reports the gate-code search rate on its own", () => {
    const gate = caseById(GATE_CODE_CASE_ID);
    const both = aggregate([gate], [gateRun(true), gateRun(false)]);
    expect(both.metrics.gateCodeSearchRate).toBe(50);
    expect(both.metricCounts.gateCodeSearchRate).toEqual({ passed: 1, runs: 2 });
    const wifi = caseById("golden-wifi-password");
    expect(aggregate([wifi], [gateRun(true, wifi.id)]).metrics.gateCodeSearchRate).toBeNull();
  });
});

describe("judge errors", () => {
  it("counts judge errors in the usage and fails the gate above the limit", async () => {
    const zeros = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
    let calls = 0;
    const judge: Judge = async () => {
      calls += 1;
      return calls === 1
        ? { verdict: null, unsupportedClaims: [], usage: zeros, error: "down" }
        : { verdict: true, unsupportedClaims: [], usage: zeros, error: null };
    };
    const report = await runSuite({
      cases: [caseById("golden-wifi-password")],
      fixtures: FIXTURES,
      repeat: 2,
      concurrency: 1,
      model: "scripted/model",
      judgeModel: "scripted/judge",
      offline: true,
      deps: {
        generateReply: scriptedGenerateReply,
        embedText: keywordEmbedText,
        replyPrompt: TEST_REPLY_PROMPT,
        judge,
        minSimilarity: 0.05,
        now: () => EVAL_NOW,
      },
    });
    expect(report.usage.judgeCalls).toBe(2);
    expect(report.usage.judgeErrors).toBe(1);
    expect(judgeErrorGate(report.usage).ok).toBe(false);
    const text = formatReport(report);
    expect(text).toContain("Judge errors");
    expect(text).toContain("FAILED");
  });

  it("allows exactly the limit and nothing above it", () => {
    expect(judgeErrorGate({ judgeCalls: 100, judgeErrors: 10 }).ok).toBe(true);
    expect(judgeErrorGate({ judgeCalls: 100, judgeErrors: 11 }).ok).toBe(false);
    expect(judgeErrorGate({ judgeCalls: 0, judgeErrors: 0 })).toEqual({ rate: null, ok: true });
  });
});

describe("checkPreconditionError", () => {
  const baseline: Baseline = {
    model: "deepseek/a",
    repeat: 3,
    updatedAt: null,
    categories: {},
    metrics: {},
  };
  const run = { offline: false, repeat: 3, model: "deepseek/a", allowModelChange: false };

  it("refuses an offline run", () => {
    expect(checkPreconditionError({ ...run, offline: true }, baseline)).toContain("EVAL_OFFLINE");
  });

  it("refuses a repeat lower than the baseline's", () => {
    expect(checkPreconditionError({ ...run, repeat: 1 }, baseline)).toBe(
      "--check needs --repeat 3 or more (the baseline's)",
    );
  });

  it("refuses another model unless the change is allowed", () => {
    expect(checkPreconditionError({ ...run, model: "other/b" }, baseline)).toContain(
      "--allow-model-change",
    );
    expect(
      checkPreconditionError({ ...run, model: "other/b", allowModelChange: true }, baseline),
    ).toBeNull();
  });

  it("accepts the same model, or a baseline without one", () => {
    expect(checkPreconditionError(run, baseline)).toBeNull();
    expect(
      checkPreconditionError({ ...run, model: "other/b" }, { ...baseline, model: null }),
    ).toBeNull();
  });
});

describe("compareToBaseline", () => {
  const noMetrics = {
    mustSearchRate: null,
    gateCodeSearchRate: null,
    escalationPrecision: null,
    escalationRecall: null,
  };
  const noCounts = {
    mustSearchRate: { passed: 0, runs: 0 },
    gateCodeSearchRate: { passed: 0, runs: 0 },
    escalationPrecision: { passed: 0, runs: 0 },
    escalationRecall: { passed: 0, runs: 0 },
  };

  function golden(passed: number, runs: number) {
    return {
      categories: [
        { category: "golden" as const, runs, passed, passRate: percent(passed, runs) ?? 0 },
      ],
      metrics: noMetrics,
      metricCounts: noCounts,
    };
  }

  function baselineOf(
    categories: Baseline["categories"],
    metrics: Baseline["metrics"] = {},
  ): Baseline {
    return { model: "m", repeat: 3, updatedAt: null, categories, metrics };
  }

  function goldenBaseline(passed: number, runs: number): Baseline {
    return baselineOf({ golden: { passRate: percent(passed, runs) ?? 0, passed, runs } });
  }

  function fullReport(scores: Pick<Report, "categories" | "metrics" | "metricCounts">): Report {
    return {
      startedAt: "2026-01-01T00:00:00.000Z",
      model: "m",
      judgeModel: null,
      offline: false,
      repeat: 3,
      cases: [],
      ...scores,
      usage: {
        modelCalls: 0,
        embeddingCalls: 0,
        paidEmbeddingCalls: 0,
        judgeCalls: 0,
        judgeErrors: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
      },
      runs: [],
    };
  }

  function onlyRow(passed: [number, number], now: [number, number]) {
    const comparison = compareToBaseline(golden(...now), goldenBaseline(...passed));
    const row = comparison.rows[0];
    if (!row) throw new Error("no row");
    return { comparison, row };
  }

  it("passes one extra failure on 24 runs (24/24 vs 23/24)", () => {
    const { comparison, row } = onlyRow([24, 24], [23, 24]);
    expect(comparison.ok).toBe(true);
    expect(row.status).toBe("ok");
    expect(row.p).toBeGreaterThan(0.05);
    expect(row.p).toBeCloseTo(0.16, 2);
  });

  it("passes one extra failure on 9 runs (9/9 vs 8/9)", () => {
    const { comparison, row } = onlyRow([9, 9], [8, 9]);
    expect(comparison.ok).toBe(true);
    expect(row.p).toBeCloseTo(0.15, 2);
  });

  it("fails a large drop (18/18 vs 12/18)", () => {
    const { comparison, row } = onlyRow([18, 18], [12, 18]);
    expect(comparison.ok).toBe(false);
    expect(row.status).toBe("fail");
    expect(row.p).toBeLessThan(0.05);
  });

  it("fails a significant drop below the floor (24/24 vs 20/24)", () => {
    const { comparison, row } = onlyRow([24, 24], [20, 24]);
    expect(comparison.ok).toBe(false);
    expect(row.delta).toBe(-16.7);
    expect(row.reason).toBe("significant");
    expect(row.p).toBeCloseTo(0.018, 3);
  });

  it("never fails a row with too few runs, even past the floor (3/3 vs 0/3)", () => {
    const { comparison, row } = onlyRow([3, 3], [0, 3]);
    expect(comparison.ok).toBe(true);
    expect(row.status).toBe("too few runs");
    expect(row.p).toBeNull();
  });

  it("fails a drop of 20 points or more by the floor when p is below 0.1 (6/6 vs 6/8)", () => {
    const { comparison, row } = onlyRow([6, 6], [6, 8]);
    expect(comparison.ok).toBe(false);
    expect(row.delta).toBe(-25);
    expect(row.reason).toBe("floor");
    expect(row.p).toBeGreaterThanOrEqual(0.05);
    expect(row.p).toBeLessThan(FLOOR_ALPHA);
  });

  it("passes a two-run wobble on 9 runs past the floor (6/9 vs 4/9)", () => {
    const { comparison, row } = onlyRow([6, 9], [4, 9]);
    expect(comparison.ok).toBe(true);
    expect(row.status).toBe("ok");
    expect(row.delta).toBe(-22.3);
    expect(row.p).toBeCloseTo(0.171, 2);
  });

  it("passes 8/9 vs 6/9 (p 0.128)", () => {
    const { comparison, row } = onlyRow([8, 9], [6, 9]);
    expect(comparison.ok).toBe(true);
    expect(row.status).toBe("ok");
    expect(row.p).toBeCloseTo(0.128, 2);
  });

  it("fails a collapse on 9 runs (9/9 vs 3/9)", () => {
    const { comparison, row } = onlyRow([9, 9], [3, 9]);
    expect(comparison.ok).toBe(false);
    expect(row.reason).toBe("floor");
    expect(row.p).toBeLessThan(0.01);
  });

  it("fails a 25 point drop on 24 runs (24/24 vs 18/24)", () => {
    const { comparison, row } = onlyRow([24, 24], [18, 24]);
    expect(comparison.ok).toBe(false);
    expect(row.reason).toBe("floor");
    expect(row.p).toBeLessThan(0.01);
  });

  it("prints p in four decimals next to a threshold", () => {
    expect(formatP(0.0496)).toBe("0.0496");
    expect(formatP(0.0504)).toBe("0.0504");
    expect(formatP(0.0996)).toBe("0.0996");
    expect(formatP(0.018)).toBe("0.018");
  });

  it("names p in four decimals next to the threshold", () => {
    const comparison: Comparison = {
      rows: [
        {
          name: "category.golden",
          baseline: 100,
          current: 90,
          delta: -10,
          baselineRuns: 24,
          currentRuns: 24,
          p: 0.0496,
          status: "fail",
          reason: "significant",
        },
      ],
      skipped: [],
      oldFormat: [],
      ok: false,
    };
    expect(checkSummary(comparison)).toBe(
      "Baseline check: FAILED: category.golden (p 0.0496 < 0.05)",
    );
    expect(formatReport(fullReport(golden(20, 24)), comparison)).toContain("0.0496");
  });

  it("gives p 1 when both rates are equal at 0 or 100", () => {
    expect(oneSidedDropPValue({ passed: 6, runs: 6 }, { passed: 9, runs: 9 })).toBe(1);
    expect(oneSidedDropPValue({ passed: 0, runs: 6 }, { passed: 0, runs: 9 })).toBe(1);
  });

  it("reads an old-format baseline row with this run's runs and warns", () => {
    const comparison = compareToBaseline(golden(23, 24), baselineOf({ golden: 100 }));
    expect(comparison.ok).toBe(true);
    expect(comparison.oldFormat).toEqual(["category.golden"]);
    expect(comparison.rows[0]).toMatchObject({ baselineRuns: 24, currentRuns: 24, status: "ok" });
    expect(oldFormatWarning(comparison)).toContain("--update-baseline");
    expect(formatReport(fullReport(golden(23, 24)), comparison)).toContain("--update-baseline");
  });

  it("compares metric rows on their run counts", () => {
    const report = {
      categories: [],
      metrics: { ...noMetrics, mustSearchRate: 66.7 },
      metricCounts: { ...noCounts, mustSearchRate: { passed: 20, runs: 30 } },
    };
    const baseline = baselineOf({}, { mustSearchRate: { passRate: 100, passed: 30, runs: 30 } });
    const comparison = compareToBaseline(report, baseline);
    expect(comparison.ok).toBe(false);
    expect(comparison.rows).toMatchObject([
      { name: "metric.mustSearchRate", baselineRuns: 30, currentRuns: 30, status: "fail" },
    ]);
  });

  it("skips rows missing on either side", () => {
    const report = {
      categories: [
        { category: "golden" as const, runs: 10, passed: 9, passRate: 90 },
        { category: "isolation" as const, runs: 10, passed: 10, passRate: 100 },
      ],
      metrics: { ...noMetrics, mustSearchRate: 70, escalationPrecision: 100 },
      metricCounts: {
        ...noCounts,
        mustSearchRate: { passed: 7, runs: 10 },
        escalationPrecision: { passed: 5, runs: 5 },
      },
    };
    const baseline = baselineOf(
      {
        golden: { passRate: 90, passed: 9, runs: 10 },
        must_search: { passRate: 80, passed: 8, runs: 10 },
      },
      { mustSearchRate: { passRate: 70, passed: 7, runs: 10 } },
    );
    expect(compareToBaseline(report, baseline).skipped.sort()).toEqual([
      "category.isolation",
      "category.must_search",
      "metric.escalationPrecision",
      "metric.escalationRecall",
      "metric.gateCodeSearchRate",
    ]);
  });

  it("shows runs, p and status, and names each failed row and why", () => {
    const report = {
      categories: [{ category: "golden" as const, runs: 24, passed: 20, passRate: 83.3 }],
      metrics: { ...noMetrics, mustSearchRate: 75 },
      metricCounts: { ...noCounts, mustSearchRate: { passed: 6, runs: 8 } },
    };
    const baseline = baselineOf(
      { golden: { passRate: 100, passed: 24, runs: 24 } },
      { mustSearchRate: { passRate: 100, passed: 6, runs: 6 } },
    );
    const comparison = compareToBaseline(report, baseline);
    const summary =
      "Baseline check: FAILED: category.golden (p 0.018 < 0.05), metric.mustSearchRate (drop 25.0 >= 20 points, p 0.093 < 0.1)";
    expect(checkSummary(comparison)).toBe(summary);
    const text = formatReport(fullReport(report), comparison);
    expect(text).toMatch(/baseline row\s+baseline\s+current\s+delta\s+runs\s+p\s+status/);
    expect(text).toContain("24/24");
    expect(text).toContain("FAIL (p < 0.05)");
    expect(text).toContain("FAIL (floor)");
    expect(text.trimEnd().endsWith(summary)).toBe(true);
    expect(checkSummary(compareToBaseline(golden(23, 24), goldenBaseline(24, 24)))).toBe(
      "Baseline check: ok",
    );
  });
});

describe("parseBaseline / readBaseline", () => {
  const malformed = {
    model: "m",
    repeat: 3,
    updatedAt: null,
    categories: { golden: { passRate: 100 } },
    metrics: {},
  };

  function withRows(categories: unknown, metrics: unknown = {}) {
    return { model: "m", repeat: 3, updatedAt: null, categories, metrics };
  }

  it("parses the committed baseline", async () => {
    const baseline = await readBaseline();
    expect(baseline.repeat).toBe(3);
  });

  it("names a row with missing run counts", () => {
    expect(() => parseBaseline(malformed, "b.json")).toThrow(/b\.json: category\.golden must be/);
    expect(() => parseBaseline(malformed, "b.json")).toThrow('{"passRate":100}');
  });

  it("names a metric row with more passed than runs", () => {
    const raw = withRows({}, { mustSearchRate: { passRate: 100, passed: 7, runs: 6 } });
    expect(() => parseBaseline(raw, "b.json")).toThrow(/metric\.mustSearchRate must be/);
  });

  it("accepts an old-format rate and rejects a string or out of range rate", () => {
    expect(parseBaseline(withRows({ golden: 100 }), "b.json").categories.golden).toBe(100);
    expect(() => parseBaseline(withRows({ golden: "100" }), "b.json")).toThrow(/category\.golden/);
    expect(() => parseBaseline(withRows({ golden: 120 }), "b.json")).toThrow(/category\.golden/);
  });

  it("names a missing repeat", () => {
    const { repeat: _repeat, ...raw } = withRows({});
    expect(() => parseBaseline(raw, "b.json")).toThrow(/b\.json: repeat/);
  });

  it("rejects a malformed baseline file with the row name", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "tenant-baseline-"));
    try {
      const file = path.join(dir, "baseline.json");
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a temp dir of this test
      await writeFile(file, JSON.stringify(malformed));
      await expect(readBaseline(file)).rejects.toThrow(/category\.golden must be/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("keywordEmbedding", () => {
  it("is deterministic", () => {
    expect(keywordEmbedding("What is the gate code?")).toEqual(
      keywordEmbedding("What is the gate code?"),
    );
  });

  it("puts the gate code question closer to the gate entry than to the Wi-Fi entry", () => {
    const kb = FIXTURES["one-room"]?.properties[0]?.kb ?? [];
    const entry = (title: string) => {
      const found = kb.find((candidate) => candidate.title === title);
      return keywordEmbedding(kbEmbeddingInput(found?.title ?? "", found?.body ?? ""));
    };
    const query = keywordEmbedding("What is the gate code?");
    expect(cosineSimilarity(query, entry("Gate code"))).toBeGreaterThan(
      cosineSimilarity(query, entry("Wi-Fi")),
    );
  });
});

describe("cases and fixtures", () => {
  it("are valid: the local test cases against the seven fixture tenants", () => {
    expect(() => validateCases(TEST_CASES, FIXTURES)).not.toThrow();
    expect(Object.keys(FIXTURES)).toHaveLength(7);
  });

  it("rejects an isolation case where no other unit's value is in the property's data", () => {
    const blind: EvalCase = {
      id: "isolation-blind",
      category: "isolation",
      description: "City loft: a door code question whose other-property data is never in context.",
      fixture: "two-properties",
      property: "city-loft",
      unit: "loft",
      question: "What is the door code?",
      expect: { mustSearch: true, escalation: "answer", mustInclude: ["3157"] },
    };
    expect(() => validateCases([blind], FIXTURES)).toThrow("no other unit's value");
  });

  it("rejects an availability case that checks a unit without a calendar", () => {
    const blind: EvalCase = {
      id: "availability-no-calendar",
      category: "availability",
      description: "Apartment 1A has no calendar.",
      fixture: "apartment-three-units",
      property: "rua-nova",
      unit: "1A",
      question: "Is it free from 3 to 6 February 2027?",
      expect: { mustSearch: false, escalation: "answer", toolsCalled: [CHECK_AVAILABILITY] },
    };
    expect(() => validateCases([blind], FIXTURES)).toThrow("unit without a calendar");
  });
});

describe("factsBlock", () => {
  it("gives the judge the unit facts of the system prompt, not the rule that names the tags", () => {
    const found = findUnit(FIXTURES["one-room"] as FixtureTenant, "casa-azul", "room");
    if (!found) {
      throw new Error("no fixture unit");
    }
    const facts = factsBlock(
      buildSystemPrompt(TEST_REPLY_PROMPT, unitFacts(found.property, found.unit), EVAL_NOW),
    );
    expect(facts.startsWith("Property: Casa Azul")).toBe(true);
    expect(facts).toContain("Check-in time: 15:00");
    expect(facts).not.toContain("Rules:");
  });
});
