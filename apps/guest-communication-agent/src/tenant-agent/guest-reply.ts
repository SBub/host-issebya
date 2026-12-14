import type { Span } from "@opentelemetry/api";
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
import { buildSystemPrompt, FALLBACK_REPLY_TEXT, toModelMessages } from "@/tenant-agent/prompt";
import { type GeneratedReply, generateReply } from "@/tenant-agent/reply-model";

// The tenant agent's reply to one guest message (issue #32, docs/design/multi-tenant.md D3, D4).
// Every database call goes through the AgentStore as the agent of this one conversation. Step
// results hold ids, facts and the model reply, never the agent token (see agent-db.ts).

type StepTools = GetStepTools<typeof inngest>;

export interface GuestReplyDeps {
  store: AgentStore;
  generateReply: typeof generateReply;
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

  async function callModel(span: Span): Promise<GeneratedReply> {
    const reply = await deps.generateReply(
      buildSystemPrompt(context.facts, deps.now()),
      toModelMessages(context.messages),
    );
    span.setAttribute("braintrust.output", reply.text);
    return reply;
  }
  const reply = await steppedSpan(
    step,
    "model-call",
    traceAnchor,
    "tenant_agent.model_call",
    attributes,
    callModel,
  );

  async function saveReply(): Promise<string> {
    const turn: ReplyTurn = {
      messages: [],
      model: reply.model,
      input_tokens: reply.inputTokens,
      output_tokens: reply.outputTokens,
      started_at: reply.startedAt,
      finished_at: reply.finishedAt,
      fallback: false,
    };
    return deps.store.saveReply(data.message_id, reply.text, turn);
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
// turned off is still answered: the guest is already waiting.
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
    const replyId = await deps.store.saveReply(data.message_id, FALLBACK_REPLY_TEXT, {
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
