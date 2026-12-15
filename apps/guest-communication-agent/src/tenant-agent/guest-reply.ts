import type { Span } from "@opentelemetry/api";
import type { ModelMessage, ToolCallPart, ToolResultPart } from "ai";
import type { GetStepTools } from "inngest";
import { inngest } from "@/lib/inngest";
import { startTraceRoot, steppedSpan } from "@/lib/tracing";
import {
  type AgentStore,
  type CheckResult,
  createAgentStore,
  type ReplyContext,
  type ReplyTurn,
  type SkipReason,
} from "@/tenant-agent/agent-db";
import { readAgentSigningKey } from "@/tenant-agent/agent-token";
import {
  GUEST_MESSAGE_SENT_EVENT,
  type GuestMessageSentData,
  guestMessageSentDataSchema,
} from "@/tenant-agent/events";
import { embedText } from "@/tenant-agent/embeddings";
import {
  ALREADY_ESCALATED_TEXT,
  ESCALATE_TO_HOST,
  runEscalateToHost,
} from "@/tenant-agent/escalate-tool";
import {
  buildSystemPrompt,
  FALLBACK_REPLY_TEXT,
  HOLDING_REPLY_TEXT,
  toModelMessages,
} from "@/tenant-agent/prompt";
import { type GeneratedReply, generateReply } from "@/tenant-agent/reply-model";
import { runSearchKnowledgeBase, SEARCH_KNOWLEDGE_BASE } from "@/tenant-agent/search-tool";

// The tenant agent's reply to one guest message (issue #32, docs/design/multi-tenant.md D3, D4).
// Every database call goes through the AgentStore as the agent of this one conversation. Step
// results hold ids, facts, model replies and tool outputs, never the agent token (see agent-db.ts).
// Each model call and each tool call is its own step, so a retry reuses them all.

// After this many rounds of tool calls the last model call is forced to answer in text.
export const MAX_TOOL_ROUNDS = 3;

type StepTools = GetStepTools<typeof inngest>;

export interface GuestReplyDeps {
  store: AgentStore;
  generateReply: typeof generateReply;
  embedText: (value: string) => Promise<number[]>;
  now: () => Date;
}

export type GuestReplyResult =
  { status: "replied"; replyId: string } | { status: "skipped"; reason: SkipReason | "invalid" };

export interface GuestReplyParams {
  data: GuestMessageSentData;
  step: StepTools;
  deps: GuestReplyDeps;
}

export async function runGuestReply({
  data,
  step,
  deps,
}: GuestReplyParams): Promise<GuestReplyResult> {
  const attributes = {
    "gca.tenant_id": data.tenant_id,
    "gca.conversation_id": data.conversation_id,
    "gca.message_id": data.message_id,
  };

  const traceAnchor = await step.run("start-trace", async () => {
    const { anchor } = await startTraceRoot("tenant_agent.guest_reply", attributes, async () => {});
    return anchor;
  });

  async function checkMessage(): Promise<CheckResult> {
    return deps.store.check(data.message_id);
  }
  const checked = await steppedSpan(
    step,
    "check",
    traceAnchor,
    "tenant_agent.check",
    attributes,
    checkMessage,
  );
  if (checked.outcome === "skip") {
    return { status: "skipped", reason: checked.reason };
  }

  async function loadContext(): Promise<ReplyContext> {
    return deps.store.load();
  }
  const context = await steppedSpan(
    step,
    "load",
    traceAnchor,
    "tenant_agent.load",
    attributes,
    loadContext,
  );

  const system = buildSystemPrompt(context.facts, deps.now());
  const messages: ModelMessage[] = toModelMessages(context.messages);
  const turnMessages: ModelMessage[] = [];
  const rounds: GeneratedReply[] = [];
  // One escalation per turn: a second call gets a fixed answer without a step or a database call.
  let escalated = false;

  async function runTool(call: GeneratedReply["toolCalls"][number], stepId: string) {
    if (call.toolName === SEARCH_KNOWLEDGE_BASE) {
      return runSearchKnowledgeBase({
        input: call.input,
        step,
        stepId,
        traceAnchor,
        attributes,
        deps: { store: deps.store, embedText: deps.embedText },
      });
    }
    if (call.toolName === ESCALATE_TO_HOST) {
      if (escalated) {
        return ALREADY_ESCALATED_TEXT;
      }
      escalated = true;
      return runEscalateToHost({
        input: call.input,
        messageId: data.message_id,
        step,
        stepId,
        traceAnchor,
        attributes,
        deps: { store: deps.store },
      });
    }
    return `Unknown tool: ${call.toolName}`;
  }

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
    const toolChoice = round === MAX_TOOL_ROUNDS ? "none" : "auto";
    async function callModel(span: Span): Promise<GeneratedReply> {
      const reply = await deps.generateReply(system, messages, { toolChoice });
      span.setAttribute("braintrust.output", reply.text);
      return reply;
    }
    const reply = await steppedSpan(
      step,
      `model-call-${round}`,
      traceAnchor,
      "tenant_agent.model_call",
      attributes,
      callModel,
    );
    rounds.push(reply);
    if (reply.toolCalls.length === 0 || round === MAX_TOOL_ROUNDS) {
      break;
    }

    const toolCallParts: ToolCallPart[] = reply.toolCalls.map((call) => ({
      type: "tool-call",
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      input: call.input,
    }));
    const assistantMessage: ModelMessage = {
      role: "assistant",
      content: reply.text ? [{ type: "text", text: reply.text }, ...toolCallParts] : toolCallParts,
    };

    const results: ToolResultPart[] = [];
    for (const [index, call] of reply.toolCalls.entries()) {
      const value = await runTool(call, `tool-${round}-${index}`);
      results.push({
        type: "tool-result",
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: { type: "text", value },
      });
    }
    const toolMessage: ModelMessage = { role: "tool", content: results };

    messages.push(assistantMessage, toolMessage);
    turnMessages.push(assistantMessage, toolMessage);
  }

  const first = rounds[0] as GeneratedReply;
  const last = rounds.at(-1) as GeneratedReply;
  if (last.text.length === 0) {
    throw new Error("[tenant-agent] the final model call returned no text");
  }

  function sumTokens(pick: (reply: GeneratedReply) => number | null): number | null {
    const counts = rounds.map(pick);
    return counts.some((count) => count === null)
      ? null
      : counts.reduce<number>((sum, count) => sum + (count as number), 0);
  }

  async function saveReply(): Promise<string> {
    const turn: ReplyTurn = {
      messages: turnMessages,
      model: last.model,
      input_tokens: sumTokens((reply) => reply.inputTokens),
      output_tokens: sumTokens((reply) => reply.outputTokens),
      started_at: first.startedAt,
      finished_at: last.finishedAt,
      fallback: false,
    };
    return deps.store.saveReply(data.message_id, last.text, turn);
  }
  const replyId = await steppedSpan(
    step,
    "save-reply",
    traceAnchor,
    "tenant_agent.save_reply",
    attributes,
    saveReply,
  );

  return { status: "replied", replyId };
}

export type GuestReplyFailureResult =
  { status: "fallback"; replyId: string } | { status: "skipped"; reason: SkipReason | "invalid" };

// After every retry failed: one fixed reply, unless the guest wrote again or a reply exists. Chat
// turned off is still answered: the guest is already waiting. When the question was already
// escalated, the reply says the host was asked; onFailure is a fresh run, so the database tells.
export async function handleGuestReplyFailure({
  data,
  step,
  deps,
}: GuestReplyParams): Promise<GuestReplyFailureResult> {
  return step.run("save-fallback-reply", async (): Promise<GuestReplyFailureResult> => {
    const checked = await deps.store.check(data.message_id);
    if (checked.outcome === "skip" && checked.reason !== "chat_off") {
      return { status: "skipped", reason: checked.reason };
    }
    const escalated = await deps.store.isEscalated(data.message_id);
    const text = escalated ? HOLDING_REPLY_TEXT : FALLBACK_REPLY_TEXT;
    const replyId = await deps.store.saveReply(data.message_id, text, {
      messages: [],
      model: null,
      input_tokens: null,
      output_tokens: null,
      started_at: null,
      finished_at: deps.now().toISOString(),
      fallback: true,
    });
    return { status: "fallback", replyId };
  }) as Promise<GuestReplyFailureResult>;
}

function buildDeps(data: GuestMessageSentData): GuestReplyDeps {
  return {
    store: createAgentStore(
      { tenantId: data.tenant_id, conversationId: data.conversation_id },
      readAgentSigningKey(),
    ),
    generateReply,
    embedText,
    now: () => new Date(),
  };
}

export const guestReplyFunction = inngest.createFunction(
  {
    id: "guest-reply",
    triggers: [{ event: GUEST_MESSAGE_SENT_EVENT }],
    // One run per conversation at a time: two quick messages never race two replies.
    concurrency: { limit: 1, key: "event.data.conversation_id" },
    retries: 3,
    onFailure: async ({ event, step }) => {
      const parsed = guestMessageSentDataSchema.safeParse(event.data.event.data);
      if (!parsed.success) {
        return { status: "skipped", reason: "invalid" } satisfies GuestReplyFailureResult;
      }
      return handleGuestReplyFailure({ data: parsed.data, step, deps: buildDeps(parsed.data) });
    },
  },
  async ({ event, step }) => {
    const parsed = guestMessageSentDataSchema.safeParse(event.data);
    if (!parsed.success) {
      return { status: "skipped", reason: "invalid" } satisfies GuestReplyResult;
    }
    return runGuestReply({ data: parsed.data, step, deps: buildDeps(parsed.data) });
  },
);
