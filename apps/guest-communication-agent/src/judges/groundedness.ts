import { z } from "zod";
import { callJudge, type JudgeCallResult } from "@/judges/judge-call";

// The groundedness judge, shared by the offline eval suite (evals/tenant-agent/) and the online
// evals (src/online-evals/). Its prompt is the PostHog prompt judge-groundedness (src/prompts).

export const DEFAULT_JUDGE_MODEL = "openai/gpt-4.1-mini";

const verdictSchema = z.object({
  grounded: z.boolean(),
  unsupported_claims: z.array(z.string()),
});

export type GroundednessVerdict = z.infer<typeof verdictSchema>;

export interface GroundednessInput {
  facts: string;
  searchResults: string[];
  hostMessages: string[];
  reply: string;
}

function groundednessPrompt(input: GroundednessInput): string {
  return [
    `<facts>\n${input.facts}\n</facts>`,
    `<search_results>\n${input.searchResults.join("\n\n")}\n</search_results>`,
    `<host_messages>\n${input.hostMessages.join("\n")}\n</host_messages>`,
    `<reply>\n${input.reply}\n</reply>`,
  ].join("\n\n");
}

// Throws on any error; see callJudge.
export function judgeGroundedness(
  model: string,
  // The judge prompt text from PostHog (src/prompts), the version the event was sampled with.
  system: string,
  input: GroundednessInput,
): Promise<JudgeCallResult<GroundednessVerdict>> {
  return callJudge({
    model,
    system,
    prompt: groundednessPrompt(input),
    schema: verdictSchema,
  });
}
