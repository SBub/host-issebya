import type { ModelMessage, ToolCallPart, ToolResultPart } from "ai";
import type { GetStepTools } from "inngest";
import { createTraceSink, noTraceSink, type TraceSink } from "@/analytics/ai-capture";
import { inngest } from "@/lib/inngest";
import { todayIn } from "@/lib/local-date";
import {
  type AgentStore,
  type CheckResult,
  createAgentStore,
  type ReplyContext,
  type ReplyTurn,
  type ReserveResult,
  type SkipReason,
} from "@/tenant-agent/agent-db";
import { readAgentSigningKey } from "@/tenant-agent/agent-token";
import {
  CHECK_AVAILABILITY,
  isDefiniteAvailability,
  runCheckAvailability,
} from "@/tenant-agent/availability-tool";
import {
  claimsReminder,
  decideAvailabilityGuard,
  type GuardDecision,
} from "@/tenant-agent/availability-guard";
import {
  GUEST_MESSAGE_SENT_EVENT,
  type GuestMessageSentData,
  guestMessageSentDataSchema,
} from "@/tenant-agent/events";
import { type EmbeddingResult, embedText } from "@/tenant-agent/embeddings";
import {
  ALREADY_ESCALATED_TEXT,
  ESCALATE_TO_HOST,
  ESCALATED_TEXT,
  runEscalateToHost,
} from "@/tenant-agent/escalate-tool";
import {
  buildSystemPrompt,
  FALLBACK_REPLY_TEXT,
  HOLDING_REPLY_TEXT,
  LIMIT_QUESTION_TEXT,
  LIMIT_REPLY_TEXT,
  toModelMessages,
} from "@/tenant-agent/prompt";
import { withLlmCallRecord } from "@/tenant-agent/llm-calls";
import { bookingLinkBaseFromEnv } from "@/tenant-agent/booking-link";
import { GET_QUOTE, QUOTE_HEADING, runGetQuote } from "@/tenant-agent/quote-tool";
import { loadPrompt, PROMPT_NAMES, type PromptVersion } from "@/prompts/posthog-prompts";
import { type GeneratedReply, generateReply, REPLY_MODEL } from "@/tenant-agent/reply-model";
import {
  generationEvent,
  generationSpanId,
  type HoldReason,
  type ReplyTraceContext,
  replyTraceId,
  type ToolSpan,
  toolSpanEvent,
  traceEnvironment,
  turnOutcomeEvent,
  turnOutcomeOf,
} from "@/tenant-agent/reply-traces";
import { runSearchKnowledgeBase, SEARCH_KNOWLEDGE_BASE } from "@/tenant-agent/search-tool";
import { type StayDates, stayDatesSchema } from "@/tenant-agent/stay-dates";
import { findOtherUnitSecrets } from "@/tenant-agent/unit-secrets";

// The tenant agent's reply to one guest message (issue #32, docs/design/multi-tenant.md D3, D4).
// Every database call goes through the AgentStore as the agent of this one conversation. Step
// results hold ids, facts, model replies and tool outputs, never the agent token (see agent-db.ts).
// Each model call and each tool call is its own step, so a retry reuses them all.

// After this many rounds of tool calls the last model call is forced to answer through send_reply.
export const MAX_TOOL_ROUNDS = 3;

export const WITHHELD_REPLY_LOG =
  "[guest-reply] withheld a reply that contained another unit's secret";

export const PRIVATE_ENTRY_LOG =
  "[guest-reply] withheld a reply because the question matched a host-only entry";

// A final reply without a valid send_reply call: a provider that ignored the forced tool call, a
// cut or malformed object. Logged with the run id and model only, never the reply text.
export const UNSTRUCTURED_REPLY_LOG = "[guest-reply] reply without structured data";

// A send_reply call held only for listing more availability claims than reply-tool.ts allows.
export const TOO_MANY_CLAIMS_LOG = "[guest-reply] reply with too many availability claims";

// escalate_to_host's question limit.
const MAX_QUESTION_LENGTH = 1000;
const DEFAULT_WITHHELD_QUESTION = "A guest asked about another unit's access details.";

// Ids only: the step result is memoized by Inngest, so it never holds a secret value.
interface SecretCheckResult {
  withheld: boolean;
  // A ticked whole-property entry was the top match of a search in this turn.
  privateEntry: boolean;
  unitIds: string[];
  entryIds: string[];
}

interface GuardStepResult {
  decision: GuardDecision;
  // The property's date the decision used, memoized so a replay re-checks with the same day.
  today: string;
  // The guest's confirmed stays on this unit, memoized so a replay and the recheck use the same
  // list.
  ownStays: StayDates[];
}

type StepTools = GetStepTools<typeof inngest>;

// traceSpanId: the generation's span id in the LLM trace, so the tool spans hang under the call that
// asked for them. Model-call steps stored before traces existed have none.
type ModelRound = GeneratedReply & { traceSpanId?: string };

export interface GuestReplyDeps {
  store: AgentStore;
  generateReply: typeof generateReply;
  embedText: (value: string) => Promise<EmbeddingResult>;
  // The guest-reply-agent prompt from PostHog (src/prompts).
  loadReplyPrompt: () => Promise<PromptVersion>;
  now: () => Date;
  // The booking link base while BOOKINGS_ENABLED is on (bookingLinkBaseFromEnv), else null; the
  // quote's link and the prompt rule follow it. Absent means off.
  bookingLinkBase?: string | null;
  // The LLM traces in PostHog (reply-traces.ts). Absent means none are sent.
  traces?: TraceSink;
}

export type GuestReplyResult =
  | { status: "replied"; replyId: string }
  | { status: "limit_reached"; replyId: string }
  | { status: "skipped"; reason: SkipReason | "invalid" };

export interface GuestReplyParams {
  data: GuestMessageSentData;
  // The Inngest run id, recorded on every llm_call row of the run.
  runId: string;
  // The Inngest attempt of the step being run (0 first): a retried step's trace events get new ids.
  attempt?: number;
  step: StepTools;
  deps: GuestReplyDeps;
}

function traceContext(
  data: GuestMessageSentData,
  runId: string,
  extra: Pick<ReplyTraceContext, "unitId" | "prompt">,
): ReplyTraceContext {
  return {
    tenantId: data.tenant_id,
    conversationId: data.conversation_id,
    messageId: data.message_id,
    runId,
    environment: traceEnvironment(),
    ...extra,
  };
}

export async function runGuestReply({
  data,
  runId,
  attempt = 0,
  step,
  deps,
}: GuestReplyParams): Promise<GuestReplyResult> {
  const traces = deps.traces ?? noTraceSink;
  async function checkMessage(): Promise<CheckResult> {
    return deps.store.check(data.message_id);
  }
  const checked = await step.run("check", checkMessage);
  if (checked.outcome === "skip") {
    return { status: "skipped", reason: checked.reason };
  }

  // Before any model call: one reply of the monthly allowance per guest message (D8).
  async function reserveReply(): Promise<ReserveResult> {
    return deps.store.reserveReply(data.message_id);
  }
  const reserved = await step.run("reserve", reserveReply);
  if (reserved.status === "limit_reached") {
    // Both writes are idempotent per guest message (UNIQUE message_id, partial UNIQUE reply). The
    // usage event is already released, so save_assistant_reply charges nothing.
    async function saveLimitReply(): Promise<string> {
      await deps.store.escalate(data.message_id, LIMIT_QUESTION_TEXT);
      return deps.store.saveReply(data.message_id, LIMIT_REPLY_TEXT, {
        messages: [],
        model: null,
        input_tokens: null,
        output_tokens: null,
        started_at: null,
        finished_at: deps.now().toISOString(),
        fallback: true,
      });
    }
    const limitReplyId = await step.run("limit-reply", saveLimitReply);
    return { status: "limit_reached", replyId: limitReplyId };
  }

  // The prompt is fetched in this step, so every replay of the run uses the same version and a
  // failed fetch retries the step.
  async function loadContext(): Promise<ReplyContext & { prompt: PromptVersion }> {
    const [loaded, prompt] = await Promise.all([deps.store.load(), deps.loadReplyPrompt()]);
    return { ...loaded, prompt };
  }
  const context = await step.run("load", loadContext);

  const bookingLinkBase = deps.bookingLinkBase ?? null;
  const system = buildSystemPrompt(context.prompt, context.facts, deps.now(), {
    bookingLinks: bookingLinkBase !== null,
  });
  const messages: ModelMessage[] = toModelMessages(context.messages);
  const turnMessages: ModelMessage[] = [];
  const rounds: ModelRound[] = [];
  const traceCtx = traceContext(data, runId, {
    unitId: context.facts.unitId ?? null,
    prompt: { name: context.prompt.name, version: context.prompt.version },
  });
  const traceId = replyTraceId(data.message_id);
  // Rebuilt from step results, so a replay lists the same spans.
  const toolSpans: ToolSpan[] = [];
  // One successful escalation per turn: a later call gets a fixed answer without a step or a
  // database call. An invalid call does not count, so the model can correct its input.
  let escalated = false;
  // A ticked whole-property entry ranked first in a search of this turn: the reply is withheld.
  let privateTopMatch = false;
  // Rebuilt from step results, so a replay records the same stays.
  const checkedStays: StayDates[] = [];
  const requestedStays: StayDates[] = [];
  const checkedResults: string[] = [];
  let quoted = false;

  async function runTool(
    call: GeneratedReply["toolCalls"][number],
    stepId: string,
  ): Promise<string> {
    if (call.toolName === SEARCH_KNOWLEDGE_BASE) {
      const outcome = await runSearchKnowledgeBase({
        input: call.input,
        step,
        stepId,
        runId,
        conversationId: data.conversation_id,
        deps: { store: deps.store, embedText: deps.embedText },
      });
      privateTopMatch ||= outcome.privateTopMatch;
      return outcome.text;
    }
    if (call.toolName === CHECK_AVAILABILITY) {
      const text = await runCheckAvailability({
        input: call.input,
        step,
        stepId,
        now: deps.now(),
        deps: { store: deps.store },
      });
      const stay = stayDatesSchema.safeParse(call.input);
      if (stay.success && isDefiniteAvailability(text)) {
        checkedStays.push(stay.data);
        checkedResults.push(text);
      }
      return text;
    }
    if (call.toolName === GET_QUOTE) {
      const text = await runGetQuote({
        input: call.input,
        step,
        stepId,
        now: deps.now(),
        deps: { store: deps.store, bookingLinkBase },
      });
      const stay = stayDatesSchema.safeParse(call.input);
      if (stay.success) {
        requestedStays.push(stay.data);
      }
      if (text.startsWith(QUOTE_HEADING)) {
        quoted = true;
      }
      return text;
    }
    if (call.toolName === ESCALATE_TO_HOST) {
      if (escalated) {
        return ALREADY_ESCALATED_TEXT;
      }
      const text = await runEscalateToHost({
        input: call.input,
        messageId: data.message_id,
        step,
        stepId,
        deps: { store: deps.store },
      });
      if (text === ESCALATED_TEXT) {
        escalated = true;
      }
      return text;
    }
    return `Unknown tool: ${call.toolName}`;
  }

  function warnInvalidStructured(reply: GeneratedReply): void {
    if (reply.tooManyClaims !== undefined) {
      console.warn(TOO_MANY_CLAIMS_LOG, { runId, model: reply.model, count: reply.tooManyClaims });
    } else {
      console.warn(UNSTRUCTURED_REPLY_LOG, { runId, model: reply.model });
    }
  }

  // warnUnstructured: the guard's regeneration, which no later step inspects, logs a reply without
  // structured data inside its own step, so an Inngest replay does not log it again.
  async function modelStep(
    stepId: string,
    toolChoice: "any" | "reply",
    warnUnstructured: boolean,
    lastAttempt: boolean,
  ): Promise<ModelRound> {
    async function callModel(): Promise<ModelRound> {
      // The input of this call, before the loop adds the tool results.
      const sent = [...messages];
      const startedAt = deps.now().toISOString();
      const generation = (outcome: Parameters<typeof generationEvent>[0]["outcome"]) =>
        generationEvent({
          ctx: traceCtx,
          stepId,
          attempt,
          toolChoice,
          willRetry: !lastAttempt,
          bookingLinks: bookingLinkBase !== null,
          system,
          messages: sent,
          outcome,
        });
      let reply: GeneratedReply;
      try {
        reply = await withLlmCallRecord(
          {
            conversationId: data.conversation_id,
            runId,
            purpose: "guest_reply",
            model: REPLY_MODEL,
          },
          deps.store.recordLlmCall,
          () => deps.generateReply(system, messages, { toolChoice }),
          (result) => ({
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            costUsd: result.costUsd,
          }),
          deps.now,
        );
      } catch (error) {
        const failed = await generation({
          ok: false,
          error,
          model: REPLY_MODEL,
          startedAt,
          finishedAt: deps.now().toISOString(),
        });
        await traces.send([failed]);
        throw error;
      }
      await traces.send([await generation({ ok: true, reply })]);
      if (
        warnUnstructured &&
        reply.availabilityClaims === null &&
        (lastAttempt || !reply.truncated)
      ) {
        warnInvalidStructured(reply);
      }
      return { ...reply, traceSpanId: generationSpanId(traceCtx, stepId, attempt) };
    }
    return step.run(stepId, callModel) as Promise<ModelRound>;
  }

  // A reply cut by the output limit is retried once as its own step (one llm_call row per paid
  // call); the cut reply counts in the turn's tokens. The retry is used whatever its finish reason.
  async function modelCall(
    stepId: string,
    toolChoice: "any" | "reply",
    warnUnstructured = false,
  ): Promise<ModelRound> {
    const reply = await modelStep(stepId, toolChoice, warnUnstructured, false);
    if (reply.truncated !== true) {
      return reply;
    }
    rounds.push(reply);
    return modelStep(`${stepId}-length`, toolChoice, warnUnstructured, true);
  }

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
    const toolChoice = round === MAX_TOOL_ROUNDS ? "reply" : "any";
    const reply = await modelCall(`model-call-${round}`, toolChoice);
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
    const parentId = reply.traceSpanId ?? traceId;
    for (const [index, call] of reply.toolCalls.entries()) {
      const stepId = `tool-${round}-${index}`;
      const value = await runTool(call, stepId);
      toolSpans.push({
        stepId,
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        input: call.input,
        output: value,
        parentId,
        guard: false,
        timestamp: reply.finishedAt,
      });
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

  const first = rounds[0] as ModelRound;
  let last = rounds.at(-1) as ModelRound;

  // Must run before secret-check and save-reply, which act on the reply actually sent. Its
  // check_availability calls are server-side, not tool calls of the model.
  // An empty or plain-text final reply has no claims (null) and is held. A model-call step memoized
  // before availabilityClaims existed has no such field: held too (fail closed).
  const loopReply = last.text;
  const loopClaims = last.availabilityClaims ?? null;
  const latestGuestText =
    context.messages.filter((row) => row.role === "guest").at(-1)?.content ?? "";
  async function decideGuard(): Promise<GuardStepResult> {
    const today = todayIn(context.facts.timezone, deps.now());
    const ownStays = await deps.store.guestStays();
    const decision = decideAvailabilityGuard({
      claims: loopClaims,
      checked: checkedStays,
      checkedResults,
      requested: requestedStays,
      quoted,
      today,
      replyText: loopReply,
      ownStays,
    });
    if (loopClaims === null) {
      warnInvalidStructured(last);
    }
    return { decision, today, ownStays };
  }
  // Runs stored before the step result held { decision, today } hold { action } at the top level;
  // runs stored before ownStays read none (fail closed: the stay is checked); a check decision
  // stored before unclaimed existed reads none.
  type StoredDecision =
    | Exclude<GuardDecision, { action: "check" }>
    | { action: "check"; stays: StayDates[]; unclaimed?: StayDates[] };
  type StoredGuardStep = { decision: StoredDecision; today: string; ownStays?: StayDates[] };
  function readDecision(decision: StoredDecision): GuardDecision {
    return decision.action === "check"
      ? { action: "check", stays: decision.stays, unclaimed: decision.unclaimed ?? [] }
      : decision;
  }
  function readGuardStep(stored: StoredGuardStep | StoredDecision): GuardStepResult {
    if ("decision" in stored) {
      return {
        decision: readDecision(stored.decision),
        today: stored.today,
        ownStays: stored.ownStays ?? [],
      };
    }
    return {
      decision: readDecision(stored),
      today: todayIn(context.facts.timezone, deps.now()),
      ownStays: [],
    };
  }
  const stored: StoredGuardStep | StoredDecision = await step.run(
    "availability-guard",
    decideGuard,
  );
  const guard = readGuardStep(stored);
  // A host-only top match withholds and escalates in secret-check anyway: no paid guard call.
  let holdForHost = guard.decision.action === "escalate" && !privateTopMatch;
  if (guard.decision.action === "check" && !privateTopMatch) {
    const callParts: ToolCallPart[] = [];
    const resultParts: ToolResultPart[] = [];
    const values: string[] = [];
    for (const [index, stay] of guard.decision.stays.entries()) {
      const toolCallId = `availability-guard-${index}`;
      const value = await runCheckAvailability({
        input: stay,
        step,
        stepId: toolCallId,
        now: deps.now(),
        deps: { store: deps.store },
      });
      values.push(value);
      toolSpans.push({
        stepId: toolCallId,
        toolCallId,
        toolName: CHECK_AVAILABILITY,
        input: stay,
        output: value,
        parentId: traceId,
        guard: true,
        timestamp: last.finishedAt,
      });
      callParts.push({ type: "tool-call", toolCallId, toolName: CHECK_AVAILABILITY, input: stay });
      resultParts.push({
        type: "tool-result",
        toolCallId,
        toolName: CHECK_AVAILABILITY,
        output: { type: "text", value },
      });
    }
    if (callParts.length > 0) {
      const guardCall: ModelMessage = { role: "assistant", content: callParts };
      const guardResult: ModelMessage = { role: "tool", content: resultParts };
      messages.push(guardCall, guardResult);
      turnMessages.push(guardCall, guardResult);
    }
    if (values.every(isDefiniteAvailability)) {
      const required = [...guard.decision.stays, ...guard.decision.unclaimed];
      // An instruction for this call only, never part of the saved conversation.
      checkedStays.push(...guard.decision.stays);
      checkedResults.push(...values);
      messages.push({
        role: "system",
        content: claimsReminder(required, checkedStays, checkedResults),
      });
      const regenerated = await modelCall("model-call-guard", "reply", true);
      rounds.push(regenerated);
      last = regenerated;
      // Pure and built from memoized values only, so a replay decides the same way without a step.
      const recheck = decideAvailabilityGuard({
        claims: regenerated.availabilityClaims ?? null,
        checked: checkedStays,
        checkedResults,
        requested: requestedStays,
        quoted,
        today: guard.today,
        replyText: regenerated.text,
        ownStays: guard.ownStays,
        guardChecked: required,
      });
      if (recheck.action !== "send") {
        holdForHost = true;
      }
    } else {
      holdForHost = true;
    }
  }
  const final = last;

  function sumTokens(pick: (reply: GeneratedReply) => number | null): number | null {
    const counts = rounds.map(pick);
    return counts.some((count) => count === null)
      ? null
      : counts.reduce<number>((sum, count) => sum + (count as number), 0);
  }

  // Before anything is saved: a reply to a question whose top match is a host-only entry, or with
  // another unit's secret value, never reaches the guest (unit-secrets.ts). A read error throws,
  // so the run fails closed into the fallback reply.
  async function checkSecrets(): Promise<SecretCheckResult> {
    const sources = await deps.store.readSecretSources();
    const hit = findOtherUnitSecrets(final.text, sources);
    const withheld = privateTopMatch || hit !== null;
    return {
      withheld,
      privateEntry: privateTopMatch,
      unitIds: hit?.unitIds ?? [],
      entryIds: hit?.entryIds ?? [],
    };
  }
  const secretCheck = await step.run("secret-check", checkSecrets);
  if (secretCheck.privateEntry) {
    console.warn(PRIVATE_ENTRY_LOG, {
      tenant_id: data.tenant_id,
      conversation_id: data.conversation_id,
      message_id: data.message_id,
    });
  }
  if (secretCheck.unitIds.length > 0) {
    console.warn(WITHHELD_REPLY_LOG, {
      tenant_id: data.tenant_id,
      conversation_id: data.conversation_id,
      message_id: data.message_id,
      unit_ids: secretCheck.unitIds,
      kb_document_ids: secretCheck.entryIds,
    });
  }
  const guestQuestion =
    latestGuestText.trim().slice(0, MAX_QUESTION_LENGTH) || DEFAULT_WITHHELD_QUESTION;

  function holdReasonOf(hold: boolean): HoldReason | null {
    if (!hold) return null;
    if (secretCheck.privateEntry) return "private_entry";
    if (secretCheck.unitIds.length > 0) return "secret_check";
    return final.availabilityClaims == null ? "invalid_reply" : "availability_guard";
  }

  // Whether an unanswered_question exists for the guest message: the model's escalate_to_host or a
  // hold. Only for the trace: a read error counts as what this run knows.
  async function escalatedAfterTurn(): Promise<boolean> {
    try {
      return await deps.store.isEscalated(data.message_id);
    } catch {
      return escalated || secretCheck.withheld || holdForHost;
    }
  }

  // The known costs of the turn; null when no call reported one.
  function sumCost(): number | null {
    const costs = rounds.flatMap((reply) => (reply.costUsd === null ? [] : [reply.costUsd]));
    return costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0);
  }

  // Both writes are idempotent per guest message, so a retry or an escalation the model already
  // made in this turn is reused.
  async function saveReply(): Promise<string> {
    const hold = secretCheck.withheld || holdForHost;
    if (hold) {
      await deps.store.escalate(data.message_id, guestQuestion);
    }
    const turn: ReplyTurn = {
      messages: turnMessages,
      model: final.model,
      input_tokens: sumTokens((reply) => reply.inputTokens),
      output_tokens: sumTokens((reply) => reply.outputTokens),
      started_at: first.startedAt,
      finished_at: final.finishedAt,
      fallback: false,
    };
    const text = hold ? HOLDING_REPLY_TEXT : final.text;
    const savedId = await deps.store.saveReply(data.message_id, text, turn);
    // After the save, so the guest never waits for PostHog.
    const heldReason = holdReasonOf(hold);
    await traces.send([
      ...toolSpans.map((span) => toolSpanEvent(traceCtx, span)),
      turnOutcomeEvent(traceCtx, {
        replyId: savedId,
        guestMessage: latestGuestText,
        replyText: text,
        outcome: turnOutcomeOf(heldReason),
        escalated: await escalatedAfterTurn(),
        heldReason,
        rounds: rounds.length,
        toolCalls: toolSpans.length,
        totalCostUsd: sumCost(),
        startedAt: first.startedAt,
        finishedAt: final.finishedAt,
      }),
    ]);
    return savedId;
  }
  const replyId = await step.run("save-reply", saveReply);

  return { status: "replied", replyId };
}

export type GuestReplyFailureResult =
  { status: "fallback"; replyId: string } | { status: "skipped"; reason: SkipReason | "invalid" };

// After every retry failed: one fixed reply, unless the guest wrote again or a reply exists. Chat
// turned off is still answered: the guest is already waiting. When the question was already
// escalated, the reply says the host was asked; onFailure is a fresh run, so the database tells.
// The reservation is released first, always (also when a newer message skips the reply), so a
// failed run never keeps a reply counted and the fallback is never charged.
export async function handleGuestReplyFailure({
  data,
  runId,
  step,
  deps,
}: GuestReplyParams): Promise<GuestReplyFailureResult> {
  return step.run("save-fallback-reply", async (): Promise<GuestReplyFailureResult> => {
    await deps.store.releaseReply(data.message_id);
    const checked = await deps.store.check(data.message_id);
    if (checked.outcome === "skip" && checked.reason !== "chat_off") {
      return { status: "skipped", reason: checked.reason };
    }
    const escalated = await deps.store.isEscalated(data.message_id);
    const text = escalated ? HOLDING_REPLY_TEXT : FALLBACK_REPLY_TEXT;
    const finishedAt = deps.now().toISOString();
    const replyId = await deps.store.saveReply(data.message_id, text, {
      messages: [],
      model: null,
      input_tokens: null,
      output_tokens: null,
      started_at: null,
      finished_at: finishedAt,
      fallback: true,
    });
    // The failed run's generations are already in the trace (same trace id, the guest message);
    // this closes it with the fallback. The prompt is the cached version, if it loads at all.
    const traces = deps.traces ?? noTraceSink;
    if (traces !== noTraceSink) {
      const prompt = await deps.loadReplyPrompt().then(
        (loaded) => ({ name: loaded.name, version: loaded.version }),
        () => null,
      );
      await traces.send([
        turnOutcomeEvent(traceContext(data, runId, { unitId: null, prompt }), {
          replyId,
          guestMessage: null,
          replyText: text,
          outcome: "fallback",
          escalated,
          heldReason: null,
          rounds: 0,
          toolCalls: 0,
          totalCostUsd: null,
          startedAt: finishedAt,
          finishedAt,
        }),
      ]);
    }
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
    loadReplyPrompt: () => loadPrompt(PROMPT_NAMES.guestReply),
    now: () => new Date(),
    bookingLinkBase: bookingLinkBaseFromEnv(),
    traces: createTraceSink(),
  };
}

// One run per conversation at a time: two quick messages never race two replies. At most 5 runs
// per tenant at a time, so one busy tenant cannot take all model capacity (D8 fairness).
export const GUEST_REPLY_CONCURRENCY: [
  { limit: number; key: string },
  { limit: number; key: string },
] = [
  { limit: 1, key: "event.data.conversation_id" },
  { limit: 5, key: "event.data.tenant_id" },
];

export const guestReplyFunction = inngest.createFunction(
  {
    id: "guest-reply",
    triggers: [{ event: GUEST_MESSAGE_SENT_EVENT }],
    concurrency: GUEST_REPLY_CONCURRENCY,
    retries: 3,
    onFailure: async ({ event, step, runId }) => {
      const parsed = guestMessageSentDataSchema.safeParse(event.data.event.data);
      if (!parsed.success) {
        return { status: "skipped", reason: "invalid" } satisfies GuestReplyFailureResult;
      }
      return handleGuestReplyFailure({
        data: parsed.data,
        runId,
        step,
        deps: buildDeps(parsed.data),
      });
    },
  },
  async ({ event, step, runId, attempt }) => {
    const parsed = guestMessageSentDataSchema.safeParse(event.data);
    if (!parsed.success) {
      return { status: "skipped", reason: "invalid" } satisfies GuestReplyResult;
    }
    return runGuestReply({
      data: parsed.data,
      runId,
      attempt,
      step,
      deps: buildDeps(parsed.data),
    });
  },
);
