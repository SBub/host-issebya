import { APICallError, asSchema, type FlexibleSchema, type ModelMessage } from "ai";
import type { AiEvent, AiEventName } from "@/analytics/ai-capture";
import { uuidV5 } from "@/analytics/posthog";
import { llmCallError, PaidCallError } from "@/tenant-agent/llm-calls";
import type { GeneratedReply } from "@/tenant-agent/reply-model";
import { REPLY_TOOLS } from "@/tenant-agent/reply-tools";

// The PostHog AI observability events of one guest reply (app_docs/tenant-agent-online-evals.md):
// one trace per guest message, one $ai_generation per paid reply model call, one $ai_span per tool
// call and one $ai_span turn_outcome at the end of the turn. Embedding calls are not captured.
// Pure: the events are built from memoized step values only, so a retried step builds the same
// events with the same uuids. guest-reply.ts sends them through a TraceSink
// (src/analytics/ai-capture.ts).

// Fixed forever: a new namespace would give a resent event a new id.
const EVENT_ID_NAMESPACE = "3c2f7c1e-8a4b-4f0d-9b6e-52d1a7e0c4f3";

const AI_PROVIDER = "openrouter";

const TURN_OUTCOME_SPAN_NAME = "turn_outcome";

export type TraceEnvironment = "production" | "preview" | "development";

export function traceEnvironment(vercelEnv = process.env.VERCEL_ENV): TraceEnvironment {
  return vercelEnv === "production" || vercelEnv === "preview" ? vercelEnv : "development";
}

export interface ReplyTraceContext {
  tenantId: string;
  conversationId: string;
  messageId: string;
  unitId: string | null;
  runId: string;
  // The guest-reply-agent prompt version from PostHog; null only when it could not be loaded.
  prompt: { name: string; version: number } | null;
  environment: TraceEnvironment;
}

// One trace per guest message: a rerun for the same message lands in the same trace.
export function replyTraceId(messageId: string): string {
  return messageId;
}

function traceEventId(...parts: (string | number)[]): string {
  return uuidV5(EVENT_ID_NAMESPACE, parts.join(":"));
}

function commonProperties(ctx: ReplyTraceContext): Record<string, unknown> {
  return {
    $ai_trace_id: replyTraceId(ctx.messageId),
    $ai_session_id: ctx.conversationId,
    $ai_prompt_name: ctx.prompt?.name ?? null,
    $ai_prompt_version: ctx.prompt?.version ?? null,
    tenant_id: ctx.tenantId,
    conversation_id: ctx.conversationId,
    message_id: ctx.messageId,
    unit_id: ctx.unitId,
    run_id: ctx.runId,
    environment: ctx.environment,
    $process_person_profile: false,
  };
}

function aiEvent(
  event: AiEventName,
  uuid: string,
  ctx: ReplyTraceContext,
  timestamp: string,
  properties: Record<string, unknown>,
): AiEvent {
  // The conversation as distinct id, without a person profile: no guest identity is sent.
  return {
    event,
    uuid,
    distinctId: ctx.conversationId,
    timestamp,
    properties: { ...commonProperties(ctx), ...properties },
  };
}

function latencySeconds(startedAt: string, finishedAt: string): number {
  return Math.max(0, (Date.parse(finishedAt) - Date.parse(startedAt)) / 1000);
}

// OpenAI chat format, which the PostHog trace view renders. The eval dataset items use the same
// messages (evals/tenant-agent/dataset.ts), so a trace's input becomes an item without translation.
interface TraceToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type TraceMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: TraceToolCall[] }
  | { role: "tool"; tool_call_id: string; name: string; content: string };

function traceToolCall(id: string, name: string, input: unknown): TraceToolCall {
  return { id, type: "function", function: { name, arguments: JSON.stringify(input ?? null) } };
}

function partsText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  // Tool calls go in tool_calls and reasoning is left out; only files are marked.
  return content
    .map((part: { type?: string; text?: string }) =>
      part.type === "text"
        ? (part.text ?? "")
        : part.type === "file" || part.type === "image"
          ? `[${part.type}]`
          : "",
    )
    .filter((text) => text !== "")
    .join("\n");
}

function toolOutputText(output: unknown): string {
  if (typeof output === "object" && output !== null && "type" in output && "value" in output) {
    const { type, value } = output as { type: string; value: unknown };
    if ((type === "text" || type === "error-text") && typeof value === "string") {
      return value;
    }
    return JSON.stringify(value);
  }
  return JSON.stringify(output ?? null);
}

// The conversation part of $ai_input, without the system message.
export function conversationTraceMessages(messages: ModelMessage[]): TraceMessage[] {
  const out: TraceMessage[] = [];
  for (const message of messages) {
    if (message.role === "system" || message.role === "user") {
      out.push({ role: message.role, content: partsText(message.content) });
    } else if (message.role === "assistant") {
      const parts = typeof message.content === "string" ? [] : message.content;
      const calls = parts.flatMap((part) =>
        part.type === "tool-call"
          ? [traceToolCall(part.toolCallId, part.toolName, part.input)]
          : [],
      );
      out.push({
        role: "assistant",
        content: partsText(message.content),
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      });
    } else {
      for (const part of message.content) {
        if (part.type === "tool-result") {
          out.push({
            role: "tool",
            tool_call_id: part.toolCallId,
            name: part.toolName,
            content: toolOutputText(part.output),
          });
        }
      }
    }
  }
  return out;
}

function toTraceMessages(system: string, messages: ModelMessage[]): TraceMessage[] {
  return [{ role: "system", content: system }, ...conversationTraceMessages(messages)];
}

type ToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
};

let toolDefinitions: Promise<ToolDefinition[]> | undefined;

// The JSON schemas the SDK sends to the provider, built once.
function replyToolDefinitions(): Promise<ToolDefinition[]> {
  toolDefinitions ??= Promise.all(
    Object.entries(REPLY_TOOLS).map(async ([name, tool]) => ({
      type: "function" as const,
      function: {
        name,
        description: tool.description ?? "",
        parameters: await asSchema(tool.inputSchema as FlexibleSchema<unknown>).jsonSchema,
      },
    })),
  );
  return toolDefinitions;
}

function outputChoices(reply: GeneratedReply): TraceMessage[] {
  if (reply.toolCalls.length > 0) {
    return [
      {
        role: "assistant",
        content: reply.text,
        tool_calls: reply.toolCalls.map((call) =>
          traceToolCall(call.toolCallId, call.toolName, call.input),
        ),
      },
    ];
  }
  if (reply.availabilityClaims !== null) {
    return [
      {
        role: "assistant",
        content: reply.text,
        tool_calls: [
          traceToolCall("send_reply", "send_reply", {
            reply: reply.text,
            availability_claims: reply.availabilityClaims,
          }),
        ],
      },
    ];
  }
  return [{ role: "assistant", content: reply.text }];
}

function httpStatus(error: unknown): number | null {
  return APICallError.isInstance(error) ? (error.statusCode ?? null) : null;
}

export function generationSpanId(ctx: ReplyTraceContext, stepId: string, attempt: number): string {
  return traceEventId("generation", ctx.runId, stepId, attempt);
}

export type GenerationOutcome =
  | { ok: true; reply: GeneratedReply }
  | { ok: false; error: unknown; model: string; startedAt: string; finishedAt: string };

// One paid model call. Its uuid is also its span id: the run, the step and the step's attempt, so
// a failed attempt and its retry are two events, and a resend of either is one.
export async function generationEvent({
  ctx,
  stepId,
  attempt,
  toolChoice,
  willRetry,
  bookingLinks,
  system,
  messages,
  outcome,
}: {
  ctx: ReplyTraceContext;
  stepId: string;
  attempt: number;
  toolChoice: "any" | "reply";
  // A reply cut by the output limit that guest-reply.ts calls again: not the reply call.
  willRetry: boolean;
  // BOOKINGS_ENABLED was on, so the system prompt had the booking link rule. Recorded so a trace
  // can become an eval dataset item (input.context.bookingLinks).
  bookingLinks: boolean;
  system: string;
  messages: ModelMessage[];
  outcome: GenerationOutcome;
}): Promise<AiEvent> {
  const spanId = generationSpanId(ctx, stepId, attempt);
  const paid = !outcome.ok && outcome.error instanceof PaidCallError ? outcome.error.usage : null;
  const usage = outcome.ok ? outcome.reply : paid;
  const startedAt = outcome.ok ? outcome.reply.startedAt : outcome.startedAt;
  const finishedAt = outcome.ok ? outcome.reply.finishedAt : outcome.finishedAt;
  return aiEvent("$ai_generation", spanId, ctx, startedAt, {
    $ai_span_id: spanId,
    $ai_span_name: stepId,
    $ai_parent_id: replyTraceId(ctx.messageId),
    $ai_model: usage?.model ?? (outcome.ok ? outcome.reply.model : outcome.model),
    $ai_provider: AI_PROVIDER,
    $ai_input: toTraceMessages(system, messages),
    $ai_tools: await replyToolDefinitions(),
    $ai_output_choices: outcome.ok ? outputChoices(outcome.reply) : [],
    $ai_input_tokens: usage?.inputTokens ?? null,
    $ai_output_tokens: usage?.outputTokens ?? null,
    $ai_total_cost_usd: usage?.costUsd ?? null,
    $ai_latency: latencySeconds(startedAt, finishedAt),
    $ai_http_status: outcome.ok ? 200 : httpStatus(outcome.error),
    $ai_is_error: !outcome.ok,
    ...(outcome.ok ? {} : { $ai_error: llmCallError(outcome.error) }),
    step_id: stepId,
    attempt,
    tool_choice: toolChoice,
    reply_call: outcome.ok && isReplyCall(outcome.reply, willRetry),
    guard_regeneration: stepId.startsWith("model-call-guard"),
    booking_links: bookingLinks,
    ...(outcome.ok ? { truncated: outcome.reply.truncated } : {}),
  });
}

// The call whose output is the reply draft: no data tool call to run, and not a cut reply that is
// called again. When the availability guard regenerates, the regenerated call is the reply sent;
// the earlier draft is a reply call too and has guard_regeneration false.
function isReplyCall(reply: GeneratedReply, willRetry: boolean): boolean {
  return reply.toolCalls.length === 0 && !(reply.truncated && willRetry);
}

// A tool call of the turn and the text the model got back. guard: a check_availability the
// availability guard ran on the server, not a call of the model.
export interface ToolSpan {
  stepId: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
  output: string;
  parentId: string;
  guard: boolean;
  // When the model call that asked for it finished.
  timestamp: string;
}

export function toolSpanEvent(ctx: ReplyTraceContext, span: ToolSpan): AiEvent {
  const spanId = traceEventId("tool", ctx.runId, span.stepId);
  return aiEvent("$ai_span", spanId, ctx, span.timestamp, {
    $ai_span_id: spanId,
    $ai_span_name: span.toolName,
    $ai_parent_id: span.parentId,
    $ai_input_state: span.input ?? null,
    $ai_output_state: span.output,
    $ai_is_error: false,
    tool_call_id: span.toolCallId,
    step_id: span.stepId,
    guard: span.guard,
  });
}

// Why the guest got the holding reply instead of the model's reply. held: the availability guard
// or an invalid structured reply; withheld: the secret check or a host-only top match.
export type HoldReason = "availability_guard" | "invalid_reply" | "secret_check" | "private_entry";

export type TurnOutcome = "sent" | "held" | "withheld" | "fallback";

export function turnOutcomeOf(holdReason: HoldReason | null): TurnOutcome {
  if (holdReason === null) return "sent";
  return holdReason === "secret_check" || holdReason === "private_entry" ? "withheld" : "held";
}

export interface ReplyOutcome {
  replyId: string;
  // null for the fallback, which does not read the thread.
  guestMessage: string | null;
  // The text saved for the guest: the model's reply, the holding reply or the fallback reply.
  replyText: string;
  outcome: TurnOutcome;
  // An unanswered_question exists for the guest message after the turn (any path escalated it).
  escalated: boolean;
  heldReason: HoldReason | null;
  // Paid model calls of the turn, retries of a cut reply included.
  rounds: number;
  toolCalls: number;
  totalCostUsd: number | null;
  startedAt: string;
  finishedAt: string;
}

// The end of the turn, an $ai_span turn_outcome under the trace. A normal run sends one per run;
// the fallback of a failed run (a fresh Inngest run) one per guest message.
export function turnOutcomeEvent(ctx: ReplyTraceContext, outcome: ReplyOutcome): AiEvent {
  const fallback = outcome.outcome === "fallback";
  const uuid = fallback
    ? traceEventId("fallback-outcome", ctx.messageId)
    : traceEventId("turn-outcome", ctx.runId);
  const output = {
    reply: outcome.replyText,
    outcome: outcome.outcome,
    escalated: outcome.escalated,
    held_reason: outcome.heldReason,
  };
  return aiEvent("$ai_span", uuid, ctx, outcome.finishedAt, {
    $ai_span_id: uuid,
    $ai_span_name: TURN_OUTCOME_SPAN_NAME,
    $ai_parent_id: replyTraceId(ctx.messageId),
    $ai_input_state: outcome.guestMessage,
    $ai_output_state: output,
    $ai_input: outcome.guestMessage,
    $ai_output: output,
    $ai_latency: latencySeconds(outcome.startedAt, outcome.finishedAt),
    $ai_is_error: fallback,
    outcome: outcome.outcome,
    escalated: outcome.escalated,
    held_reason: outcome.heldReason,
    fallback,
    reply_id: outcome.replyId,
    rounds: outcome.rounds,
    tool_calls: outcome.toolCalls,
    total_cost_usd: outcome.totalCostUsd,
  });
}
