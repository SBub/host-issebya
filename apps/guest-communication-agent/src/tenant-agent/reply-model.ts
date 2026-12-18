import { generateText, type ModelMessage } from "ai";
import { MODEL } from "@/agent/run-model";
import { openRouterCostUsd, openrouterToolChoice } from "@/lib/openrouter";
import { PaidCallError } from "@/tenant-agent/llm-calls";
import { CHECK_AVAILABILITY, checkAvailabilityTool } from "@/tenant-agent/availability-tool";
import { ESCALATE_TO_HOST, escalateToHostTool } from "@/tenant-agent/escalate-tool";
import { GET_QUOTE, getQuoteTool } from "@/tenant-agent/quote-tool";
import {
  type AvailabilityClaim,
  parseReplyOutput,
  SEND_REPLY,
  sendReplyTool,
  tooManyClaimsCount,
} from "@/tenant-agent/reply-tool";
import { SEARCH_KNOWLEDGE_BASE, searchKnowledgeBaseTool } from "@/tenant-agent/search-tool";

// Fits the send_reply JSON together with the reasoning tokens a reasoning model spends from the
// same budget (see run-model.ts).
const MAX_OUTPUT_TOKENS = 2000;

export const REPLY_MODEL = MODEL;

interface ReplyToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

export interface GeneratedReply {
  text: string;
  toolCalls: ReplyToolCall[];
  // The claims of a valid send_reply call; null when the structured reply was missing or invalid.
  availabilityClaims: AvailabilityClaim[] | null;
  // The claim count of a send_reply call rejected only for listing more than MAX_CLAIMS claims.
  tooManyClaims?: number;
  // The output limit cut the completion (finish reason "length"); guest-reply.ts retries it once.
  truncated: boolean;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  startedAt: string;
  finishedAt: string;
}

export interface GenerateReplyOptions {
  // "any": a data tool or send_reply must be called. "reply": send_reply is forced (the last round
  // of the tool loop and the guard's regeneration).
  toolChoice: "any" | "reply";
}

// LANDMINE: a forced tool call, not JSON schema output. OpenRouter lists tool_choice for every
// provider of the reply model but structured_outputs for only some. The reply calls use
// openrouterToolChoice (openrouter.ts), which routes only to providers that honour tool_choice.
function sdkToolChoice(toolChoice: GenerateReplyOptions["toolChoice"]) {
  return toolChoice === "reply"
    ? ({ type: "tool", toolName: SEND_REPLY } as const)
    : ("required" as const);
}

interface SdkToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
  invalid?: boolean;
}

function rawReplyText(input: unknown): string {
  if (typeof input === "object" && input !== null && "reply" in input) {
    const reply = (input as { reply: unknown }).reply;
    if (typeof reply === "string") return reply.trim();
  }
  return "";
}

// Data tool calls win over a send_reply of the same round: the loop runs them and asks again, so a
// reply written before the tool results is never sent.
function mapReply(
  text: string,
  calls: SdkToolCall[],
): Pick<GeneratedReply, "text" | "toolCalls" | "availabilityClaims" | "tooManyClaims"> {
  const dataCalls = calls.filter((call) => call.toolName !== SEND_REPLY);
  if (dataCalls.length > 0) {
    return {
      text,
      toolCalls: dataCalls.map((call) => ({
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        input: call.input,
      })),
      availabilityClaims: null,
    };
  }
  const replyCall = calls.find((call) => call.toolName === SEND_REPLY);
  if (replyCall === undefined) {
    return { text, toolCalls: [], availabilityClaims: null };
  }
  const parsed = replyCall.invalid === true ? null : parseReplyOutput(replyCall.input);
  if (parsed === null) {
    const replyText = rawReplyText(replyCall.input);
    const count = replyCall.invalid === true ? null : tooManyClaimsCount(replyCall.input);
    return count === null
      ? { text: replyText, toolCalls: [], availabilityClaims: null }
      : { text: replyText, toolCalls: [], availabilityClaims: null, tooManyClaims: count };
  }
  return { text: parsed.reply, toolCalls: [], availabilityClaims: parsed.claims };
}

// One model call. The tools have no execute, so the SDK stops after this call and returns the tool
// calls for the guest-reply loop to run in their own steps. A completion without text and without
// any tool call throws a PaidCallError (its llm_call row keeps the cost) so the Inngest step retries it,
// unless the output limit cut it: a truncated reply is returned for guest-reply.ts to retry.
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
      model: openrouterToolChoice.chat(model),
      system,
      messages,
      // LANDMINE: the only system message in messages is guest-reply.ts's claimsReminder, built from
      // the guard's stay dates and fixed labels of the check results, never from guest text. Unset, the SDK warns on every guard call.
      allowSystemInMessages: true,
      tools: {
        [SEARCH_KNOWLEDGE_BASE]: searchKnowledgeBaseTool,
        [ESCALATE_TO_HOST]: escalateToHostTool,
        [CHECK_AVAILABILITY]: checkAvailabilityTool,
        [GET_QUOTE]: getQuoteTool,
        [SEND_REPLY]: sendReplyTool,
      },
      toolChoice: sdkToolChoice(toolChoice),
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      // LANDMINE: no SDK retries. Each paid HTTP attempt must be its own Inngest step attempt, so
      // withLlmCallRecord writes one llm_call row per attempt instead of one row for up to three.
      maxRetries: 0,
      experimental_telemetry: { isEnabled: true, functionId: "tenant_agent.guest_reply" },
    });
    const text = result.text.trim();
    const calls: SdkToolCall[] = result.toolCalls;
    const usage = {
      model,
      inputTokens: result.usage.inputTokens ?? null,
      outputTokens: result.usage.outputTokens ?? null,
      costUsd: openRouterCostUsd(result.response.body),
    };
    const truncated = result.finishReason === "length";
    if (text.length === 0 && calls.length === 0 && !truncated) {
      console.warn(`[tenant-agent] empty model reply (finishReason ${result.finishReason})`);
      throw new PaidCallError("empty reply", usage);
    }
    return {
      ...mapReply(text, calls),
      truncated,
      ...usage,
      startedAt,
      finishedAt: new Date().toISOString(),
    };
  };
}

export const generateReply = createGenerateReply(REPLY_MODEL);
