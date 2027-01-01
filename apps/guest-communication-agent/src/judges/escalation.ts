import { z } from "zod";
import { callJudge, type JudgeCallResult } from "@/judges/judge-call";

// The escalation judge: should the agent have escalated to the host, given what it could see? The
// verdict compares that with what the agent did. Its prompt is the PostHog prompt judge-escalation
// (src/prompts). No caller since the online evals moved to PostHog; kept for later.

const verdictSchema = z.object({
  expected: z.enum(["answer", "escalate", "unsure"]),
  reason: z.string(),
});

export type EscalationVerdict = z.infer<typeof verdictSchema>;

export interface EscalationInput {
  facts: string;
  searchResults: string[];
  hostMessages: string[];
  guestMessage: string;
  escalated: boolean;
  reply: string;
}

function escalationPrompt(input: EscalationInput): string {
  return [
    `<facts>\n${input.facts}\n</facts>`,
    `<search_results>\n${input.searchResults.join("\n\n")}\n</search_results>`,
    `<host_messages>\n${input.hostMessages.join("\n")}\n</host_messages>`,
    `<guest_message>\n${input.guestMessage}\n</guest_message>`,
    `<agent_escalated>\n${input.escalated ? "yes" : "no"}\n</agent_escalated>`,
    `<reply>\n${input.reply}\n</reply>`,
  ].join("\n\n");
}

// Throws on any error; see callJudge.
export function judgeEscalation(
  model: string,
  // The judge prompt text from PostHog (src/prompts), the version the event was sampled with.
  system: string,
  input: EscalationInput,
): Promise<JudgeCallResult<EscalationVerdict>> {
  return callJudge({
    model,
    system,
    prompt: escalationPrompt(input),
    schema: verdictSchema,
  });
}
