import type { GetStepTools } from "inngest";
import { judgeEscalation } from "@/judges/escalation";
import { judgeGroundedness } from "@/judges/groundedness";
import { factsBlock } from "@/judges/inputs";
import { inngest } from "@/lib/inngest";
import { startTraceRoot, steppedSpan } from "@/lib/tracing";
import { type OnlineEvalConfig, readOnlineEvalConfig } from "@/online-evals/config";
import {
  createEvalReadStore,
  createEvalScoreStore,
  type EvalReadStore,
  type EvalScoreRow,
  type EvalScoreStore,
  type JudgeInputs,
} from "@/online-evals/eval-db";
import {
  ONLINE_EVAL_REPLY_SAMPLED_EVENT,
  type OnlineEvalEventData,
  onlineEvalEventDataSchema,
} from "@/online-evals/events";
import { currentJudgeVersions } from "@/online-evals/versions";
import { readAgentSigningKey } from "@/tenant-agent/agent-token";
import { withLlmCallRecord } from "@/tenant-agent/llm-calls";
import { buildSystemPrompt } from "@/tenant-agent/prompt";

// Scores one sampled reply with one judge, after the reply was sent (issue #93, D10). The judge
// call is recorded in llm_call with purpose eval_judge, platform cost: this run never reserves a
// reply and never writes a usage_event, so the tenant's quota is untouched.

type StepTools = GetStepTools<typeof inngest>;

const REASON_MAX = 1000;

export interface ScoreReplyDeps {
  readStore: EvalReadStore;
  scoreStore: EvalScoreStore;
  judgeGroundedness: typeof judgeGroundedness;
  judgeEscalation: typeof judgeEscalation;
  config: Pick<OnlineEvalConfig, "dailyUsdCap" | "judgeModel">;
  now: () => Date;
}

type SkipReason = "invalid" | "stale_version" | "already_scored" | "usd_cap" | "not_eligible";

export type ScoreReplyResult =
  | { status: "scored"; verdict: EvalScoreRow["verdict"]; llmCallId: string | null }
  | { status: "skipped"; reason: SkipReason };

type Verdict = Pick<EvalScoreRow, "verdict" | "score" | "reason" | "model" | "llmCallId">;

export async function runScoreReply({
  data,
  runId,
  step,
  deps,
}: {
  data: OnlineEvalEventData;
  runId: string;
  step: StepTools;
  deps: ScoreReplyDeps;
}): Promise<ScoreReplyResult> {
  // A prompt or the judge model changed after the event was sent: the sampler sends the new
  // version's event.
  if (data.judge_version !== currentJudgeVersions(deps.config.judgeModel)[data.judge]) {
    return { status: "skipped", reason: "stale_version" };
  }

  const attributes = {
    "gca.tenant_id": data.tenant_id,
    "gca.conversation_id": data.conversation_id,
    "gca.message_id": data.message_id,
    "gca.eval_judge": data.judge,
  };

  const traceAnchor = await step.run("start-trace", async () => {
    const { anchor } = await startTraceRoot("online_eval.score", attributes, async () => {});
    return anchor;
  });

  // Re-checked here: the cap may be reached between the sampler's plan and this run.
  async function checkReply(): Promise<SkipReason | null> {
    if (await deps.scoreStore.isScored(data.message_id, data.judge, data.judge_version)) {
      return "already_scored";
    }
    const budget = await deps.scoreStore.budgetToday(deps.now());
    if (budget.spent_usd >= deps.config.dailyUsdCap) {
      console.warn(
        `[online-evals] daily USD cap reached (${budget.spent_usd} of ${deps.config.dailyUsdCap}), not scoring ${data.message_id}`,
      );
      return "usd_cap";
    }
    return null;
  }
  const skip = await steppedSpan(
    step,
    "check",
    traceAnchor,
    "online_eval.check",
    attributes,
    checkReply,
  );
  if (skip) {
    return { status: "skipped", reason: skip };
  }

  async function loadInputs(): Promise<JudgeInputs | null> {
    return deps.readStore.loadJudgeInputs(data.message_id);
  }
  const inputs = await steppedSpan(
    step,
    "load",
    traceAnchor,
    "online_eval.load",
    attributes,
    loadInputs,
  );
  if (!inputs) {
    return { status: "skipped", reason: "not_eligible" };
  }

  async function judgeReply(): Promise<Verdict> {
    const judged = inputs as JudgeInputs;
    const facts = factsBlock(buildSystemPrompt(judged.facts, deps.now()));
    const model = deps.config.judgeModel;
    let llmCallId: string | null = null;
    async function record(row: Parameters<EvalScoreStore["recordJudgeCall"]>[1]): Promise<void> {
      llmCallId = await deps.scoreStore.recordJudgeCall(data.tenant_id, row);
    }
    const base = {
      conversationId: data.conversation_id,
      runId,
      purpose: "eval_judge" as const,
      model,
    };
    const usage = (result: {
      model: string;
      inputTokens: number;
      outputTokens: number;
      costUsd: number;
    }) => ({
      model: result.model,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      costUsd: result.costUsd,
    });

    if (data.judge === "groundedness") {
      const result = await withLlmCallRecord(
        base,
        record,
        () =>
          deps.judgeGroundedness(model, {
            facts,
            searchResults: judged.searchResults,
            hostMessages: judged.hostMessages,
            reply: judged.reply,
          }),
        usage,
        deps.now,
      );
      return {
        verdict: result.output.grounded ? "pass" : "fail",
        score: null,
        reason: result.output.unsupported_claims.join("; ").slice(0, REASON_MAX),
        model: result.model,
        llmCallId,
      };
    }

    const result = await withLlmCallRecord(
      base,
      record,
      () =>
        deps.judgeEscalation(model, {
          facts,
          searchResults: judged.searchResults,
          hostMessages: judged.hostMessages,
          guestMessage: judged.guestMessage,
          escalated: judged.escalated,
          reply: judged.reply,
        }),
      usage,
      deps.now,
    );
    const { expected, reason } = result.output;
    return {
      verdict:
        expected === "unsure"
          ? "unsure"
          : (expected === "escalate") === judged.escalated
            ? "pass"
            : "fail",
      score: null,
      reason: reason.slice(0, REASON_MAX),
      model: result.model,
      llmCallId,
    };
  }
  const verdict = await steppedSpan(
    step,
    "judge",
    traceAnchor,
    "online_eval.judge",
    attributes,
    judgeReply,
  );

  async function saveScore(): Promise<null> {
    await deps.scoreStore.insertScore({
      tenantId: data.tenant_id,
      conversationId: data.conversation_id,
      messageId: data.message_id,
      judge: data.judge,
      judgeVersion: data.judge_version,
      ...verdict,
    });
    return null;
  }
  await steppedSpan(step, "save", traceAnchor, "online_eval.save", attributes, saveScore);

  return { status: "scored", verdict: verdict.verdict, llmCallId: verdict.llmCallId };
}

function buildDeps(data: OnlineEvalEventData): ScoreReplyDeps {
  return {
    readStore: createEvalReadStore(
      { tenantId: data.tenant_id, conversationId: data.conversation_id },
      readAgentSigningKey(),
    ),
    scoreStore: createEvalScoreStore(),
    judgeGroundedness,
    judgeEscalation,
    config: readOnlineEvalConfig(),
    now: () => new Date(),
  };
}

// At most 2 judge runs per tenant at a time, so one busy tenant never takes all judge capacity.
export const onlineEvalScoreFunction = inngest.createFunction(
  {
    id: "online-eval-score",
    triggers: [{ event: ONLINE_EVAL_REPLY_SAMPLED_EVENT }],
    concurrency: [{ limit: 2, key: "event.data.tenant_id" }],
    retries: 2,
  },
  async ({ event, step, runId }) => {
    const parsed = onlineEvalEventDataSchema.safeParse(event.data);
    if (!parsed.success) {
      return { status: "skipped", reason: "invalid" } satisfies ScoreReplyResult;
    }
    return runScoreReply({ data: parsed.data, runId, step, deps: buildDeps(parsed.data) });
  },
);
