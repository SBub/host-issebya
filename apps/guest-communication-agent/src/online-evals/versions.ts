import { judgeVersion } from "@/judges/version";
import type { JudgeVersions } from "@/online-evals/sample";
import { type LoadPrompt, PROMPT_NAMES, type PromptVersion } from "@/prompts/posthog-prompts";

type JudgeName = keyof JudgeVersions;

export type JudgePrompts = Record<JudgeName, PromptVersion>;

export const JUDGE_PROMPT_NAMES = {
  groundedness: PROMPT_NAMES.groundedness,
  escalation: PROMPT_NAMES.escalation,
} as const;

async function loadJudgePrompts(loadPrompt: LoadPrompt): Promise<JudgePrompts> {
  const [groundedness, escalation] = await Promise.all([
    loadPrompt(JUDGE_PROMPT_NAMES.groundedness),
    loadPrompt(JUDGE_PROMPT_NAMES.escalation),
  ]);
  return { groundedness, escalation };
}

// A judge's version is a hash of its prompt text (the PostHog version at the label) and the
// configured judge model, so a new prompt version or model scores the same replies again. The
// text, not the PostHog version number, is hashed: a version that only changes the config keeps
// the scores.
export function judgeVersionsFor(prompts: JudgePrompts, model: string): JudgeVersions {
  return {
    groundedness: judgeVersion(prompts.groundedness.text, model),
    escalation: judgeVersion(prompts.escalation.text, model),
  };
}

// The judge versions the sampler, the scorer and the report use.
export async function currentJudgeVersions(
  model: string,
  loadPrompt: LoadPrompt,
): Promise<JudgeVersions> {
  return judgeVersionsFor(await loadJudgePrompts(loadPrompt), model);
}
