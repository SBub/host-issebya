import type { GetStepTools } from "inngest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { inngest } from "@/lib/inngest";
import type { EvalReadStore, JudgeInputs } from "@/online-evals/eval-db";
import type { OnlineEvalEventData } from "@/online-evals/events";
import { type OnlineReportRow, summariseOnlineReport } from "@/online-evals/report";
import {
  inSample,
  type JudgeVersions,
  type OnlineEvalEvent,
  type ReplyCandidate,
} from "@/online-evals/sample";
import { runSampler, type SamplerDeps } from "@/online-evals/sampler";
import { runScoreReply, type ScoreReplyDeps } from "@/online-evals/score-reply";
import { testJudgeVersions, testLoadPrompt } from "../prompts/test-prompts";
import { memoizingStep } from "../tenant-agent/memoizing-step";
import { escalationJudge, fakeScoreStore, judgeInputs } from "./fakes";

// The whole online eval path with an in-memory database and mocked judges, no network: the sampler
// plans and sends events, each event runs the scorer, a second sampler run scores nothing new.

const TENANT_A = "00000000-0000-0000-0000-00000000000a";
const TENANT_B = "00000000-0000-0000-0000-00000000000b";
const NOW = new Date("2026-12-16T12:00:00Z");

interface FakeReply {
  tenantId: string;
  conversationId: string;
  messageId: string;
  createdAt: string;
  fallback: boolean;
  inputs: JudgeInputs;
}

function reply(tenant: "a" | "b", index: number, fallback = false): FakeReply {
  return {
    tenantId: tenant === "a" ? TENANT_A : TENANT_B,
    conversationId: `00000000-0000-0000-0004-00000000000${tenant}`,
    messageId: `00000000-0000-0000-0005-${tenant}${String(index).padStart(11, "0")}`,
    createdAt: new Date(NOW.getTime() - (60 - index) * 60_000).toISOString(),
    fallback,
    inputs: judgeInputs({ reply: `Reply ${tenant}${index}` }),
  };
}

function fakeDatabase(replies: FakeReply[]) {
  const usageEvents: unknown[] = [];
  const scoreStore = fakeScoreStore();
  const { scores, llmCalls } = scoreStore;

  // Like public.eval_reply_candidates: no fallback, in the sample, a judge version missing.
  scoreStore.store.candidates = vi.fn(async ({ versions, samplePercent }) =>
    replies
      .filter((row) => !row.fallback && inSample(row.messageId, samplePercent))
      .map((row): ReplyCandidate => ({
        tenant_id: row.tenantId,
        conversation_id: row.conversationId,
        message_id: row.messageId,
        created_at: row.createdAt,
        missing_judges: (["groundedness", "escalation"] as const).filter(
          (judge) => !scores.has(`${row.messageId}|${judge}|${versions[judge]}`),
        ),
      }))
      .filter((row) => row.missing_judges.length > 0),
  );
  // Like public.eval_budget_today.
  scoreStore.store.budgetToday = vi.fn(async () => {
    const scored: Record<string, Set<string>> = {};
    for (const row of scores.values()) {
      (scored[row.tenantId] ??= new Set()).add(row.messageId);
    }
    return {
      spent_usd: llmCalls.reduce((sum, call) => sum + (call.record.costUsd ?? 0), 0),
      scored_by_tenant: Object.fromEntries(
        Object.entries(scored).map(([tenant, ids]) => [tenant, ids.size]),
      ),
    };
  });

  // The conversation token sees only its own conversation.
  function readStoreFor(data: OnlineEvalEventData): EvalReadStore {
    return {
      loadJudgeInputs: async (messageId) => {
        const found = replies.find(
          (row) =>
            row.messageId === messageId &&
            row.tenantId === data.tenant_id &&
            row.conversationId === data.conversation_id,
        );
        return found && !found.fallback ? found.inputs : null;
      },
    };
  }

  return { scoreStore, scores, llmCalls, usageEvents, readStoreFor };
}

// Tenant A's replies are judged ungrounded, tenant B's grounded.
const judgeGroundedness = vi.fn(
  async (_model: string, _system: string, input: { reply: string }) => ({
    output: {
      grounded: !input.reply.startsWith("Reply a"),
      unsupported_claims: input.reply.startsWith("Reply a") ? ["an invented door code"] : [],
    },
    model: "judge-model",
    inputTokens: 100,
    outputTokens: 10,
    costUsd: 0.001,
  }),
);

function harness(replies: FakeReply[]) {
  const db = fakeDatabase(replies);
  const judgeEscalation = escalationJudge({ expected: "answer", reason: "The KB answers it." });

  function scoreDeps(data: OnlineEvalEventData): ScoreReplyDeps {
    return {
      readStore: db.readStoreFor(data),
      scoreStore: db.scoreStore.store,
      judgeGroundedness,
      judgeEscalation,
      loadPrompt: testLoadPrompt,
      config: { dailyUsdCap: 1, judgeModel: "judge-model" },
      now: () => NOW,
    };
  }

  async function score(event: OnlineEvalEvent, memo = new Map<string, string>()) {
    return runScoreReply({
      data: event.data,
      runId: `run-${event.id}`,
      step: memoizingStep(memo).step,
      deps: scoreDeps(event.data),
    });
  }

  // One sampler run; every sent event runs the scorer, like Inngest delivering it. A shared memo
  // makes a second call an Inngest replay of the same run.
  async function sample(
    options: { versions?: JudgeVersions; memo?: Map<string, string>; tenantDailyCap?: number } = {},
  ) {
    const sent: OnlineEvalEvent[] = [];
    const { step } = memoizingStep(options.memo);
    const sendEvent = vi.fn(async (_id: string, events: OnlineEvalEvent[]) => {
      sent.push(...events);
      return { ids: events.map((event) => event.id) };
    });
    const deps: SamplerDeps = {
      scoreStore: db.scoreStore.store,
      config: {
        samplePercent: 100,
        tenantDailyCap: options.tenantDailyCap ?? 3,
        dailyUsdCap: 1,
        estCostPerJudgeUsd: 0.001,
      },
      versions: options.versions ?? testJudgeVersions("judge-model"),
      now: () => NOW,
    };
    const result = await runSampler({
      step: { ...step, sendEvent } as unknown as GetStepTools<typeof inngest>,
      deps,
    });
    for (const event of sent) {
      await score(event);
    }
    return { result, sent };
  }

  return { db, sample, score, judgeEscalation };
}

afterEach(() => {
  vi.restoreAllMocks();
  judgeGroundedness.mockClear();
});

describe("online evals, the whole path", () => {
  it("scores the sample once, within the caps, as platform cost, and reports it", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const replies = [
      ...[1, 2, 3, 4, 5].map((index) => reply("a", index)),
      reply("a", 6, true),
      reply("b", 1),
    ];
    const { db, sample, score } = harness(replies);

    const first = await sample();
    expect(first.result).toEqual({
      candidates: 6,
      sent: 8,
      stoppedTenants: [TENANT_A],
      usdCapReached: false,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(TENANT_A));
    // No score for the current judge versions yet: the first run logs the re-score once.
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(expect.stringContaining("re-judges"));
    expect(info).toHaveBeenCalledWith(expect.stringContaining("groundedness="));
    expect(info).toHaveBeenCalledWith(expect.stringContaining("escalation="));
    info.mockClear();
    const scoredReplies = new Set([...db.scores.values()].map((row) => row.messageId));
    expect(scoredReplies).toEqual(
      new Set([
        replies[0]?.messageId,
        replies[1]?.messageId,
        replies[2]?.messageId,
        replies[6]?.messageId,
      ]),
    );
    expect(scoredReplies.has(replies[5]?.messageId as string)).toBe(false);
    expect(db.scores.size).toBe(8);
    expect(db.llmCalls).toHaveLength(8);
    expect(db.llmCalls.every((call) => call.record.purpose === "eval_judge")).toBe(true);
    expect(db.usageEvents).toEqual([]);

    // Run 2 over the same window: tenant A is at its cap, everything else is scored.
    const second = await sample();
    expect(second.result.sent).toBe(0);
    expect(info).not.toHaveBeenCalled();
    expect(db.scores.size).toBe(8);

    // An Inngest retry of an event that already finished: still one row, no second judge call.
    const calls = judgeGroundedness.mock.calls.length;
    const retried = first.sent.find((event) => event.data.judge === "groundedness");
    expect(await score(retried as OnlineEvalEvent)).toEqual({
      status: "skipped",
      reason: "already_scored",
    });
    expect(judgeGroundedness.mock.calls.length).toBe(calls);
    expect(db.scores.size).toBe(8);

    // The report from the fake rows: tenant A (all ungrounded) first.
    const rows: OnlineReportRow[] = [TENANT_A, TENANT_B].map((tenant) => {
      const own = [...db.scores.values()].filter((row) => row.tenantId === tenant);
      const count = (judge: string, verdict: string) =>
        own.filter((row) => row.judge === judge && row.verdict === verdict).length;
      return {
        tenant_id: tenant,
        tenant_name: tenant === TENANT_A ? "Tenant A" : "Tenant B",
        replies_scored: new Set(own.map((row) => row.messageId)).size,
        groundedness_pass: count("groundedness", "pass"),
        groundedness_fail: count("groundedness", "fail"),
        groundedness_unsure: count("groundedness", "unsure"),
        escalation_tp: 0,
        escalation_fp: 0,
        escalation_fn: 0,
        escalation_tn: count("escalation", "pass"),
        escalation_unsure: count("escalation", "unsure"),
        judge_cost_usd: db.llmCalls
          .filter((call) => call.tenantId === tenant)
          .reduce((sum, call) => sum + (call.record.costUsd ?? 0), 0),
      };
    });
    const report = summariseOnlineReport(rows, { minGroundedness: 80, minScored: 1 });
    expect(report.map((row) => [row.tenantName, row.groundednessRate, row.belowThreshold])).toEqual(
      [
        ["Tenant A", 0, true],
        ["Tenant B", 100, false],
      ],
    );

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("logs only the judge whose version changed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { sample } = harness([reply("a", 1), reply("b", 1)]);

    await sample();
    info.mockClear();

    const versions = { ...testJudgeVersions("judge-model"), groundedness: "groundedness-v2" };
    const second = await sample({ versions });
    expect(info).toHaveBeenCalledTimes(1);
    const message = String(info.mock.calls[0]?.[0]);
    expect(message).toContain("groundedness=groundedness-v2");
    expect(message).not.toContain("escalation=");
    expect(second.sent.length).toBeGreaterThan(0);
    expect(second.sent.every((event) => event.data.judge === "groundedness")).toBe(true);
  });

  it("logs once when Inngest replays a run", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { sample } = harness([1, 2, 3, 4, 5].map((index) => reply("a", index)));
    const memo = new Map<string, string>();

    const first = await sample({ memo, tenantDailyCap: 3 });
    const replay = await sample({ memo, tenantDailyCap: 3 });
    expect(first.result.stoppedTenants).toEqual([TENANT_A]);
    expect(replay.result).toEqual(first.result);
    expect(info).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
