import { ESCALATION_JUDGE_VERSION } from "@/judges/escalation";
import { GROUNDEDNESS_JUDGE_VERSION } from "@/judges/groundedness";
import type { JudgeVersions } from "@/online-evals/sample";

// The judge versions the sampler, the scorer and the report use: a hash of each prompt.
export const CURRENT_JUDGE_VERSIONS: JudgeVersions = {
  groundedness: GROUNDEDNESS_JUDGE_VERSION,
  escalation: ESCALATION_JUDGE_VERSION,
};
