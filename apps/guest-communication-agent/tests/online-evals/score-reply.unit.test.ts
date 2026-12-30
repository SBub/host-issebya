import { describe, expect, it, vi } from "vitest";
import type { EvalReadStore, JudgeInputs } from "@/online-evals/eval-db";
import type { OnlineEvalEventData } from "@/online-evals/events";
import { runScoreReply, type ScoreReplyDeps } from "@/online-evals/score-reply";
import { testJudgeVersions, testLoadPrompt } from "../prompts/test-prompts";
import { memoizingStep } from "../tenant-agent/memoizing-step";
import {
  escalationJudge,
  fakeScoreStore,
  type FakeScoreStoreOptions,
  groundednessJudge,
  judgeInputs,
  scoreKey,
} from "./fakes";

const IDS = {
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  conversation_id: "00000000-0000-0000-0004-00000000000a",
  message_id: "00000000-0000-0000-0005-0000000000aa",
};

function event(judge: "groundedness" | "escalation"): OnlineEvalEventData {
  return { ...IDS, judge, judge_version: testJudgeVersions("judge-model")[judge] };
}

function setup({
  inputs = judgeInputs(),
  store = {},
  grounded = { grounded: true, unsupported_claims: [] },
  expected = { expected: "answer" as const, reason: "The knowledge base has the code." },
}: {
  inputs?: JudgeInputs | null;
  store?: FakeScoreStoreOptions;
  grounded?: { grounded: boolean; unsupported_claims: string[] };
  expected?: { expected: "answer" | "escalate" | "unsure"; reason: string };
} = {}) {
  const scoreStore = fakeScoreStore(store);
  const readStore: EvalReadStore = { loadJudgeInputs: vi.fn(async () => inputs) };
  const deps: ScoreReplyDeps = {
    readStore,
    scoreStore: scoreStore.store,
    judgeGroundedness: groundednessJudge(grounded),
    judgeEscalation: escalationJudge(expected),
    loadPrompt: testLoadPrompt,
    config: { dailyUsdCap: 1, judgeModel: "judge-model" },
    now: () => new Date("2026-12-16T10:00:00Z"),
  };
  return { deps, readStore, ...scoreStore };
}

function run(data: OnlineEvalEventData, deps: ScoreReplyDeps, memo = new Map<string, string>()) {
  return runScoreReply({ data, runId: "run-1", step: memoizingStep(memo).step, deps });
}

describe("runScoreReply groundedness", () => {
  it("saves a pass with the judge call's llm_call id", async () => {
    const { deps, scores, llmCalls } = setup();
    expect(await run(event("groundedness"), deps)).toEqual({
      status: "scored",
      verdict: "pass",
      llmCallId: llmCalls[0]?.id,
    });
    const saved = scores.get(
      scoreKey(IDS.message_id, "groundedness", testJudgeVersions("judge-model").groundedness),
    );
    expect(saved).toMatchObject({
      verdict: "pass",
      llmCallId: llmCalls[0]?.id,
      model: "judge-model",
    });
    expect(deps.judgeGroundedness).toHaveBeenCalledWith(
      "judge-model",
      "Test groundedness judge.",
      expect.objectContaining({
        searchResults: ["Door code: the code is 4821."],
        reply: "The door code is 4821.",
      }),
    );
  });

  it("saves a fail with the unsupported claims as the reason", async () => {
    const { deps, scores } = setup({
      grounded: { grounded: false, unsupported_claims: ["the code is 1234", "free parking"] },
    });
    await run(event("groundedness"), deps);
    expect([...scores.values()][0]).toMatchObject({
      verdict: "fail",
      reason: "the code is 1234; free parking",
    });
  });
});

describe("runScoreReply escalation", () => {
  it.each([
    ["escalate", true, "pass"],
    ["escalate", false, "fail"],
    ["answer", false, "pass"],
    ["answer", true, "fail"],
    ["unsure", true, "unsure"],
  ] as const)("judged %s on a reply escalated=%s is %s", async (expected, escalated, verdict) => {
    const { deps, scores } = setup({
      inputs: judgeInputs({ escalated }),
      expected: { expected, reason: "because" },
    });
    await run(event("escalation"), deps);
    expect([...scores.values()][0]).toMatchObject({
      judge: "escalation",
      verdict,
      reason: "because",
    });
    expect(deps.judgeEscalation).toHaveBeenCalledWith(
      "judge-model",
      "Test escalation judge.",
      expect.objectContaining({ escalated, guestMessage: "What is the door code?" }),
    );
  });
});

describe("runScoreReply skips", () => {
  it("calls no judge for a reply that cannot be judged (a fallback reply)", async () => {
    const { deps, scores } = setup({ inputs: null });
    expect(await run(event("groundedness"), deps)).toEqual({
      status: "skipped",
      reason: "not_eligible",
    });
    expect(deps.judgeGroundedness).not.toHaveBeenCalled();
    expect(scores.size).toBe(0);
  });

  it("calls no judge for an already scored reply", async () => {
    const { deps } = setup();
    await run(event("groundedness"), deps);
    expect(await run(event("groundedness"), deps)).toEqual({
      status: "skipped",
      reason: "already_scored",
    });
    expect(deps.judgeGroundedness).toHaveBeenCalledTimes(1);
  });

  it("calls no judge and does not throw once the USD cap is reached", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deps, readStore } = setup({
      store: { budget: () => ({ spent_usd: 1, scored_by_tenant: {} }) },
    });
    expect(await run(event("escalation"), deps)).toEqual({ status: "skipped", reason: "usd_cap" });
    expect(deps.judgeEscalation).not.toHaveBeenCalled();
    expect(readStore.loadJudgeInputs).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("daily USD cap reached"));
    warn.mockRestore();
  });

  it("skips an event of an older judge version", async () => {
    const { deps } = setup();
    expect(await run({ ...event("groundedness"), judge_version: "000000000000" }, deps)).toEqual({
      status: "skipped",
      reason: "stale_version",
    });
    expect(deps.judgeGroundedness).not.toHaveBeenCalled();
  });

  it("skips an event versioned for another judge model", async () => {
    const { deps } = setup();
    for (const judge of ["groundedness", "escalation"] as const) {
      const data = { ...event(judge), judge_version: testJudgeVersions("old-model")[judge] };
      expect(await run(data, deps)).toEqual({ status: "skipped", reason: "stale_version" });
    }
    expect(deps.judgeGroundedness).not.toHaveBeenCalled();
    expect(deps.judgeEscalation).not.toHaveBeenCalled();
  });
});

describe("runScoreReply cost record", () => {
  it("records the judge call as eval_judge for the conversation, platform cost only", async () => {
    const { deps, llmCalls } = setup();
    await run(event("groundedness"), deps);
    expect(llmCalls).toHaveLength(1);
    expect(llmCalls[0]).toMatchObject({
      tenantId: IDS.tenant_id,
      record: {
        purpose: "eval_judge",
        conversationId: IDS.conversation_id,
        runId: "run-1",
        model: "judge-model",
        status: "ok",
        costUsd: 0.001,
      },
    });
    // The deps carry no reserve or usage path: scoring never touches the tenant's quota.
    expect(Object.keys(deps.scoreStore).sort()).toEqual([
      "budgetToday",
      "candidates",
      "insertScore",
      "isScored",
      "judgesWithoutScores",
      "recordJudgeCall",
    ]);
  });

  it("records an error row and rethrows when the judge call fails", async () => {
    const { deps, llmCalls, scores } = setup();
    deps.judgeGroundedness = vi.fn(async () => {
      throw new Error("invalid JSON from the judge");
    });
    await expect(run(event("groundedness"), deps)).rejects.toThrow("invalid JSON from the judge");
    expect(llmCalls[0]?.record).toMatchObject({
      purpose: "eval_judge",
      status: "error",
      error: "invalid JSON from the judge",
    });
    expect(scores.size).toBe(0);
  });

  it("still saves the score without an llm_call id when the cost record fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, scores } = setup({ store: { recordFails: true } });
    expect(await run(event("groundedness"), deps)).toMatchObject({
      status: "scored",
      llmCallId: null,
    });
    expect([...scores.values()][0]).toMatchObject({ verdict: "pass", llmCallId: null });
    error.mockRestore();
  });

  it("reuses the memoized verdict when the run is retried after the judge step", async () => {
    const { deps, scores, store } = setup();
    const insertScore = store.insertScore;
    deps.scoreStore = {
      ...store,
      insertScore: vi
        .fn(insertScore)
        .mockRejectedValueOnce(new Error("connection reset")) as typeof insertScore,
    };
    const memo = new Map<string, string>();
    await expect(run(event("groundedness"), deps, memo)).rejects.toThrow("connection reset");
    expect(await run(event("groundedness"), deps, memo)).toMatchObject({ status: "scored" });
    expect(deps.judgeGroundedness).toHaveBeenCalledTimes(1);
    expect(scores.size).toBe(1);
  });
});
