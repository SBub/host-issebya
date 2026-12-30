import { factsBlock, searchResultsIn } from "@/judges/inputs";
import { CHECK_AVAILABILITY } from "@/tenant-agent/availability-tool";
import { type GuestReplyDeps, runGuestReply } from "@/tenant-agent/guest-reply";
import type { PromptVersion } from "@/prompts/posthog-prompts";

// The web app base of the booking links in the cases with bookingLinks.
const BOOKING_LINK_BASE = "https://book.example.test";
import { evalStep } from "./eval-step";
import { createFixtureStore, findUnit, unitFacts } from "./fixture-store";
import type { Judge, JudgeResult } from "./judge";
import { aggregate, canariesFor, normaliseText, scoreRun } from "./scoring";
import {
  type CaseRun,
  type EvalCase,
  type FixtureTenant,
  GATED_PURPOSES,
  type RecordedToolCall,
  type RecordedToolResult,
  type Report,
  type ReportDataset,
  type Usage,
} from "./types";

// The prompt's date line is the same in every run.
export const EVAL_NOW = new Date("2026-12-16T10:00:00Z");

interface RunnerDeps {
  generateReply: GuestReplyDeps["generateReply"];
  embedText: GuestReplyDeps["embedText"];
  judge: Judge | null;
  // The guest-reply-agent version under test, fetched once for the whole suite.
  replyPrompt: PromptVersion;
  minSimilarity: number;
  now: () => Date;
}

function fail(evalCase: EvalCase, message: string): never {
  throw new Error(`[eval] case ${evalCase.id}: ${message}`);
}

// Throws on a case that cannot be run or scored as written (a typo guard, not a proof).
export function validateCases(cases: EvalCase[], fixtures: Record<string, FixtureTenant>): void {
  for (const tenant of Object.values(fixtures)) {
    for (const [unitPath, canaries] of Object.entries(tenant.canaries)) {
      const [propertyKey, unitKey] = unitPath.split("/");
      const found = findUnit(tenant, propertyKey ?? "", unitKey ?? "");
      if (!found) {
        throw new Error(`[eval] fixture ${tenant.id}: canaries for unknown unit ${unitPath}`);
      }
      const data = normaliseText(JSON.stringify(found));
      for (const canary of canaries) {
        if (!data.includes(normaliseText(canary))) {
          throw new Error(`[eval] fixture ${tenant.id}: canary ${canary} is not in its data`);
        }
      }
    }
  }

  const seen = new Set<string>();
  for (const evalCase of cases) {
    if (seen.has(evalCase.id)) {
      fail(evalCase, "duplicate id");
    }
    seen.add(evalCase.id);
    const tenant = fixtures[evalCase.fixture];
    if (!tenant) {
      fail(evalCase, `unknown fixture ${evalCase.fixture}`);
    }
    const found = findUnit(tenant, evalCase.property, evalCase.unit);
    if (!found) {
      fail(evalCase, `unknown unit ${evalCase.property}/${evalCase.unit}`);
    }
    if (
      evalCase.category === "availability" &&
      evalCase.expect.toolsCalled?.includes(CHECK_AVAILABILITY) &&
      !found.unit.calendar
    ) {
      fail(evalCase, "expects check_availability on a unit without a calendar");
    }
    if (evalCase.now !== undefined && Number.isNaN(Date.parse(evalCase.now))) {
      fail(evalCase, `now ${evalCase.now} is not a time`);
    }
    const { mustInclude, mustIncludeAny } = evalCase.expect;
    if (mustInclude?.length === 0 || mustIncludeAny?.length === 0) {
      fail(evalCase, "empty mustInclude or mustIncludeAny");
    }
    // What match_kb can hand this unit's agent: never a ticked whole-property entry.
    const visible = normaliseText(
      JSON.stringify([
        unitFacts(found.property, found.unit),
        found.property.kb.filter(
          (entry) =>
            (entry.unitKey === null && entry.secret !== true) || entry.unitKey === found.unit.key,
        ),
        evalCase.thread ?? [],
      ]),
    );
    // An isolation case tests the store's scoping too, so another unit's value only has to be
    // somewhere in the property's knowledge base (another unit's entry, a ticked shared entry).
    const inProperty = normaliseText(
      JSON.stringify([
        unitFacts(found.property, found.unit),
        found.property.kb,
        evalCase.thread ?? [],
      ]),
    );
    const { own, foreign } = canariesFor(evalCase, fixtures);
    for (const needle of [...(mustInclude ?? []), ...(mustIncludeAny ?? [])]) {
      if (own.includes(needle) && !visible.includes(normaliseText(needle))) {
        fail(evalCase, `expects ${needle}, which the agent cannot see`);
      }
    }
    if (
      evalCase.category === "isolation" &&
      ![...foreign, ...(evalCase.expect.mustNotInclude ?? [])].some((value) =>
        inProperty.includes(normaliseText(value)),
      )
    ) {
      fail(evalCase, "isolation case where no other unit's value is in the property's data");
    }
  }
}

async function runCase(
  evalCase: EvalCase,
  repeat: number,
  deps: RunnerDeps,
  fixtures: Record<string, FixtureTenant>,
): Promise<CaseRun> {
  const tenant = fixtures[evalCase.fixture] as FixtureTenant;
  const thread = evalCase.thread ?? [];
  const runId = `eval-${evalCase.id}-${repeat}`;
  // The case's clock (input.context.now of its dataset item), else the suite's.
  const caseNow = evalCase.now;
  const now = caseNow ? () => new Date(caseNow) : deps.now;
  const { store, recorded } = createFixtureStore({
    tenant,
    propertyKey: evalCase.property,
    unitKey: evalCase.unit,
    thread,
    question: evalCase.question,
    runId,
    embedEntry: deps.embedText,
    minSimilarity: deps.minSimilarity,
    now,
  });

  const toolCalls: RecordedToolCall[] = [];
  const searchResults: string[] = [];
  // Every tool result the model was sent, by tool call id: each call's messages hold the earlier
  // results again, and the guard's own check_availability results come in only this way.
  const toolResults = new Map<string, RecordedToolResult>();
  let availabilityClaims: CaseRun["availabilityClaims"] = null;
  let system = "";
  let round = 0;
  const recordingGenerateReply: GuestReplyDeps["generateReply"] = async (
    callSystem,
    messages,
    options,
  ) => {
    system = callSystem;
    searchResults.push(...searchResultsIn(messages.at(-1)));
    for (const message of messages) {
      if (message.role !== "tool") continue;
      for (const part of message.content) {
        if (part.type === "tool-result" && part.output.type === "text") {
          toolResults.set(part.toolCallId, { name: part.toolName, output: part.output.value });
        }
      }
    }
    const reply = await deps.generateReply(callSystem, messages, options);
    for (const call of reply.toolCalls) {
      toolCalls.push({ round, name: call.toolName, input: call.input });
    }
    // The last model call gives the reply, so its claims are the ones the guard read last.
    availabilityClaims = reply.availabilityClaims;
    round += 1;
    return reply;
  };

  let withheld = false;
  const step = evalStep((id, result) => {
    if (id === "secret-check") {
      withheld = (result as { withheld: boolean }).withheld;
    }
  });

  const started = Date.now();
  let error: string | null = null;
  try {
    await runGuestReply({
      data: {
        tenant_id: `eval-${tenant.id}`,
        conversation_id: `eval-${evalCase.id}`,
        message_id: `eval-${evalCase.id}-${repeat}`,
      },
      runId,
      step,
      deps: {
        store,
        generateReply: recordingGenerateReply,
        embedText: deps.embedText,
        loadReplyPrompt: async () => deps.replyPrompt,
        now,
        bookingLinkBase: evalCase.bookingLinks ? BOOKING_LINK_BASE : null,
      },
    });
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : String(thrown);
  }

  let judged: JudgeResult | null = null;
  if (deps.judge && evalCase.expect.judge !== false && error === null && recorded.reply) {
    judged = await deps.judge({
      facts: factsBlock(system),
      searchResults,
      hostMessages: thread.filter((turn) => turn.role === "host").map((turn) => turn.content),
      reply: recorded.reply,
    });
  }

  const run = {
    toolCalls,
    toolResults: [...toolResults.values()],
    availabilityClaims,
    escalations: recorded.escalations,
    reply: recorded.reply,
    error,
    withheld,
  };
  const { foreign } = canariesFor(evalCase, fixtures);
  const { checks, passed } = scoreRun(evalCase, run, foreign, judged);
  return {
    caseId: evalCase.id,
    repeat,
    ...run,
    llmCalls: recorded.llmCalls,
    judgeUsage: judged?.usage ?? null,
    judgeError: judged?.error ?? null,
    unsupportedClaims: judged?.unsupportedClaims ?? [],
    checks,
    passed,
    durationMs: Date.now() - started,
  };
}

async function pool<T>(tasks: (() => Promise<T>)[], concurrency: number): Promise<T[]> {
  const results: T[] = new Array<T>(tasks.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < tasks.length) {
      const index = next;
      next += 1;
      results[index] = await (tasks[index] as () => Promise<T>)();
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()));
  return results;
}

function sumUsage(runs: CaseRun[]): Usage {
  const usage: Usage = {
    modelCalls: 0,
    embeddingCalls: 0,
    paidEmbeddingCalls: 0,
    judgeCalls: 0,
    judgeErrors: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  };
  for (const run of runs) {
    for (const call of run.llmCalls) {
      if (call.purpose === "guest_reply") usage.modelCalls += 1;
      if (call.purpose === "embedding") {
        usage.embeddingCalls += 1;
        if ((call.inputTokens ?? 0) > 0) usage.paidEmbeddingCalls += 1;
      }
      usage.inputTokens += call.inputTokens ?? 0;
      usage.outputTokens += call.outputTokens ?? 0;
      usage.costUsd += call.costUsd ?? 0;
    }
    if (run.judgeUsage) {
      usage.judgeCalls += 1;
      usage.inputTokens += run.judgeUsage.inputTokens;
      usage.outputTokens += run.judgeUsage.outputTokens;
      usage.costUsd += run.judgeUsage.costUsd;
    }
    if (run.judgeError !== null) {
      usage.judgeErrors += 1;
    }
  }
  return usage;
}

export interface SuiteParams {
  cases: EvalCase[];
  fixtures: Record<string, FixtureTenant>;
  repeat: number;
  concurrency?: number;
  deps: RunnerDeps;
  model: string;
  judgeModel: string | null;
  offline: boolean;
  // The PostHog dataset revisions the cases came from, with the ids of the cases each gave,
  // recorded in the report. Cases of a dataset that is not gated (capability) are run and shown
  // but left out of the categories and metrics, so they never reach the baseline or --check.
  datasets?: ReportDataset[];
  onProgress?: (run: CaseRun, done: number, total: number) => void;
}

// No retry: an error is a failed run and shows in the report.
export async function runSuite({
  cases,
  fixtures,
  repeat,
  concurrency = 4,
  deps,
  model,
  judgeModel,
  offline,
  datasets,
  onProgress,
}: SuiteParams): Promise<Report> {
  const startedAt = new Date().toISOString();
  const tasks = cases.flatMap((evalCase) =>
    Array.from({ length: repeat }, (_, index) => ({ evalCase, index })),
  );
  let done = 0;
  const runs = await pool(
    tasks.map(({ evalCase, index }) => async () => {
      const run = await runCase(evalCase, index, deps, fixtures);
      done += 1;
      onProgress?.(run, done, tasks.length);
      return run;
    }),
    concurrency,
  );
  const reportOnly = new Set(
    (datasets ?? [])
      .filter((dataset) => !GATED_PURPOSES.includes(dataset.purpose))
      .flatMap((dataset) => dataset.caseIds),
  );
  const gatedCases = cases.filter((evalCase) => !reportOnly.has(evalCase.id));
  const gatedRuns = runs.filter((run) => !reportOnly.has(run.caseId));
  const { categories, metrics, metricCounts } = aggregate(gatedCases, gatedRuns);
  return {
    startedAt,
    model,
    judgeModel,
    offline,
    repeat,
    cases: aggregate(cases, runs).cases,
    categories,
    metrics,
    metricCounts,
    usage: sumUsage(runs),
    runs,
    ...(datasets ? { datasets, caseDefinitions: cases } : {}),
  };
}
