import { type GroundednessInput, judgeGroundedness } from "@/judges/groundedness";
import type { JudgeUsage } from "./types";

// The offline suite's view of the groundedness judge (src/judges/groundedness.ts): an error is a
// result, never a throw, so one failed judge call does not stop the suite.

export interface JudgeResult {
  verdict: boolean | null;
  unsupportedClaims: string[];
  usage: JudgeUsage;
  error: string | null;
}

export type Judge = (input: GroundednessInput) => Promise<JudgeResult>;

// prompt: the judge-groundedness text from PostHog, fetched once by the CLI.
export function createJudge(model: string, prompt: string): Judge {
  return async function judge(input: GroundednessInput): Promise<JudgeResult> {
    try {
      const result = await judgeGroundedness(model, prompt, input);
      return {
        verdict: result.output.grounded,
        unsupportedClaims: result.output.unsupported_claims,
        usage: {
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          costUsd: result.costUsd,
        },
        error: null,
      };
    } catch (error) {
      return {
        verdict: null,
        unsupportedClaims: [],
        usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };
}
