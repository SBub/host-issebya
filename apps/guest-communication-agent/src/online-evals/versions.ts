import { ESCALATION_JUDGE_PROMPT } from "@/judges/escalation";
import { GROUNDEDNESS_JUDGE_PROMPT } from "@/judges/groundedness";
import { judgeVersion } from "@/judges/version";
import type { JudgeVersions } from "@/online-evals/sample";

// The judge versions the sampler, the scorer and the report use: a hash of each prompt and the
// configured judge model.
export function currentJudgeVersions(model: string): JudgeVersions {
  return {
    groundedness: judgeVersion(GROUNDEDNESS_JUDGE_PROMPT, model),
    escalation: judgeVersion(ESCALATION_JUDGE_PROMPT, model),
  };
}
