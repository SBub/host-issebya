import { generateText, type ModelMessage } from "ai";
import { MODEL } from "@/agent/run-model";
import { openRouterCostUsd, openrouter } from "@/lib/openrouter";
import { PaidCallError } from "@/tenant-agent/llm-calls";
import { CHECK_AVAILABILITY, checkAvailabilityTool } from "@/tenant-agent/availability-tool";
import { ESCALATE_TO_HOST, escalateToHostTool } from "@/tenant-agent/escalate-tool";
import { GET_QUOTE, getQuoteTool } from "@/tenant-agent/quote-tool";
import { SEARCH_KNOWLEDGE_BASE, searchKnowledgeBaseTool } from "@/tenant-agent/search-tool";

// A reasoning model spends thinking tokens from the same budget (see run-model.ts).
const MAX_OUTPUT_TOKENS = 1000;

export const REPLY_MODEL = MODEL;

interface ReplyToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

export interface GeneratedReply {
  text: string;
  toolCalls: ReplyToolCall[];
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  startedAt: string;
  finishedAt: string;
}

export interface GenerateReplyOptions {
  // "none" forces a text reply (the last round of the tool loop).
  toolChoice: "auto" | "none";
}

// One model call. The tools have no execute, so the SDK stops after this call and returns the tool
// calls for the guest-reply loop to run in their own steps. An empty reply without tool calls
// throws a PaidCallError (its llm_call row keeps the cost) so the Inngest step retries it.
export function createGenerateReply(
  model: string,
): (
  system: string,
  messages: ModelMessage[],
  options: GenerateReplyOptions,
) => Promise<GeneratedReply> {
  return async function generateReplyWith(system, messages, { toolChoice }) {
    const startedAt = new Date().toISOString();
    const result = await generateText({
      model: openrouter.chat(model),
      system,
      messages,
      tools: {
        [SEARCH_KNOWLEDGE_BASE]: searchKnowledgeBaseTool,
        [ESCALATE_TO_HOST]: escalateToHostTool,
        [CHECK_AVAILABILITY]: checkAvailabilityTool,
        [GET_QUOTE]: getQuoteTool,
      },
      toolChoice,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      // LANDMINE: no SDK retries. Each paid HTTP attempt must be its own Inngest step attempt, so
      // withLlmCallRecord writes one llm_call row per attempt instead of one row for up to three.
      maxRetries: 0,
      experimental_telemetry: { isEnabled: true, functionId: "tenant_agent.guest_reply" },
    });
    const text = result.text.trim();
    const toolCalls = result.toolCalls.map((call) => ({
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: call.input,
    }));
    const usage = {
      model,
      inputTokens: result.usage.inputTokens ?? null,
      outputTokens: result.usage.outputTokens ?? null,
      costUsd: openRouterCostUsd(result.response.body),
    };
    if (text.length === 0 && toolCalls.length === 0) {
      console.warn(`[tenant-agent] empty model reply (finishReason ${result.finishReason})`);
      throw new PaidCallError("empty reply", usage);
    }
    return {
      text,
      toolCalls,
      ...usage,
      startedAt,
      finishedAt: new Date().toISOString(),
    };
  };
}

export const generateReply = createGenerateReply(REPLY_MODEL);
