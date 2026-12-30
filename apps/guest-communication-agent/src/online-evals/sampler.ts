import type { GetStepTools } from "inngest";
import { inngest } from "@/lib/inngest";
import { ReplayMiddleware, runWhenDue, scheduledTriggers } from "@/lib/scheduled";
import { type OnlineEvalConfig, readOnlineEvalConfig } from "@/online-evals/config";
import { createEvalScoreStore, type EvalScoreStore } from "@/online-evals/eval-db";
import { type JudgeVersions, planSample, type SamplePlan } from "@/online-evals/sample";
import { currentJudgeVersions } from "@/online-evals/versions";
import { loadPrompt } from "@/prompts/posthog-prompts";

// Every hour: plan the online eval sample and send one event per (reply, judge) (issue #93, D10).
// A reached cap is logged (tenant ids only) and never fails the run. Ids and counts only, through
// the service role, as in tenant-agent/sweeper.ts.

type StepTools = GetStepTools<typeof inngest>;

export interface SamplerDeps {
  scoreStore: EvalScoreStore;
  config: Pick<
    OnlineEvalConfig,
    "samplePercent" | "tenantDailyCap" | "dailyUsdCap" | "estCostPerJudgeUsd"
  >;
  versions: JudgeVersions;
  now: () => Date;
}

export interface SamplerResult {
  candidates: number;
  sent: number;
  stoppedTenants: string[];
  usdCapReached: boolean;
}

export async function runSampler({
  step,
  deps,
}: {
  step: StepTools;
  deps: SamplerDeps;
}): Promise<SamplerResult> {
  // Logs live inside the steps: a memoized step does not run again on an Inngest replay, so each
  // line prints once per run.
  async function findNewJudges() {
    const newJudges = await deps.scoreStore.judgesWithoutScores(deps.versions);
    if (newJudges.length > 0) {
      const versions = newJudges.map((judge) => `${judge}=${deps.versions[judge]}`).join(", ");
      console.info(
        `[online-evals] no eval_score for the current judge versions (${versions}): this run re-judges the last 48 hours of replies for these judges, within the caps`,
      );
    }
    return newJudges;
  }
  await step.run("has-current-scores", findNewJudges);
  const candidates = await step.run("find-candidates", () =>
    deps.scoreStore.candidates({
      versions: deps.versions,
      samplePercent: deps.config.samplePercent,
    }),
  );
  const budget = await step.run("budget", () => deps.scoreStore.budgetToday(deps.now()));

  async function planAndWarn(): Promise<SamplePlan> {
    const planned = planSample({
      candidates,
      budget,
      config: deps.config,
      versions: deps.versions,
    });
    if (planned.stopped.tenant.length > 0) {
      console.warn(
        `[online-evals] tenant daily cap (${deps.config.tenantDailyCap}) reached for ${planned.stopped.tenant.join(", ")}`,
      );
    }
    if (planned.stopped.usd) {
      console.warn(
        `[online-evals] daily USD cap (${deps.config.dailyUsdCap}) reached, spent ${budget.spent_usd}`,
      );
    }
    return planned;
  }
  const plan = await step.run("plan", planAndWarn);
  if (plan.events.length > 0) {
    await step.sendEvent("send-eval-events", plan.events);
  }
  return {
    candidates: candidates.length,
    sent: plan.events.length,
    stoppedTenants: plan.stopped.tenant,
    usdCapReached: plan.stopped.usd,
  };
}

export const onlineEvalSamplerFunction = inngest.createFunction(
  {
    id: "online-eval-sampler",
    triggers: scheduledTriggers("online-eval-sampler", "40 * * * *"),
    middleware: [ReplayMiddleware],
  },
  async ({ step, isReplay }) => {
    const config = readOnlineEvalConfig();
    const scoreStore = createEvalScoreStore();
    // Outside a step: a replay refetches (cached per process), so a moved label takes effect at the
    // next hourly run at the latest.
    const versions = await currentJudgeVersions(config.judgeModel, loadPrompt);
    async function hasCandidate() {
      const { samplePercent } = config;
      const found = await scoreStore.candidates({ versions, samplePercent, maxRows: 1 });
      return found.length > 0;
    }
    return runWhenDue<SamplerResult>({
      isReplay,
      isDue: hasCandidate,
      idle: { candidates: 0, sent: 0, stoppedTenants: [], usdCapReached: false },
      work: () =>
        runSampler({ step, deps: { scoreStore, config, versions, now: () => new Date() } }),
    });
  },
);
