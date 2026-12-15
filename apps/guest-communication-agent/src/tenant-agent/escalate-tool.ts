import type { Span } from "@opentelemetry/api";
import { tool } from "ai";
import type { GetStepTools } from "inngest";
import { z } from "zod";
import type { inngest } from "@/lib/inngest";
import { steppedSpan, type TraceAnchor } from "@/lib/tracing";
import type { AgentStore } from "@/tenant-agent/agent-db";

// Hands a question the agent cannot answer to the host (issue #51, D9). One steppedSpan (see
// AGENTS.md, tool tiers): the step memo plus the UNIQUE message_id of unanswered_question make a
// retry harmless. The model chooses only the question text: the guest message id comes from the
// run's event, never from the model.

export const ESCALATE_TO_HOST = "escalate_to_host";

const escalateInputSchema = z.object({ question: z.string().trim().min(1).max(1000) });

// No execute: the guest-reply loop runs each call in its own step.
export const escalateToHostTool = tool({
  description:
    "Ask the host a question that neither the unit facts nor the knowledge base answer. Pass the guest's question as one short self-contained sentence. The host replies in this chat later.",
  inputSchema: escalateInputSchema,
});

export const ESCALATED_TEXT =
  "The host has been asked and will reply in this chat. Tell the guest that, briefly.";
export const ALREADY_ESCALATED_TEXT =
  "The host was already asked in this turn. Tell the guest the host will reply in this chat.";
export const INVALID_QUESTION_TEXT = "Invalid question: pass one short text question.";

interface EscalateToolDeps {
  store: AgentStore;
}

export interface RunEscalateParams {
  input: unknown;
  messageId: string;
  step: GetStepTools<typeof inngest>;
  stepId: string;
  traceAnchor: TraceAnchor;
  attributes: Record<string, string>;
  deps: EscalateToolDeps;
}

export async function runEscalateToHost({
  input,
  messageId,
  step,
  stepId,
  traceAnchor,
  attributes,
  deps,
}: RunEscalateParams): Promise<string> {
  async function escalateToHost(span: Span): Promise<string> {
    const parsed = escalateInputSchema.safeParse(input);
    if (!parsed.success) {
      return INVALID_QUESTION_TEXT;
    }
    const questionId = await deps.store.escalate(messageId, parsed.data.question);
    span.setAttribute("gca.unanswered_question_id", questionId);
    return ESCALATED_TEXT;
  }
  return steppedSpan(
    step,
    stepId,
    traceAnchor,
    `gen_ai.tool.${ESCALATE_TO_HOST}`,
    {
      ...attributes,
      "gen_ai.tool.name": ESCALATE_TO_HOST,
      "gen_ai.operation.name": "execute_tool",
    },
    escalateToHost,
  );
}
