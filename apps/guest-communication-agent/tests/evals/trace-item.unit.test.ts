import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { deriveCoverage } from "../../evals/tenant-agent/coverage";
import { caseMessages, parseDatasetItem } from "../../evals/tenant-agent/dataset";
import { traceToDatasetItem, type TraceEvent } from "../../evals/tenant-agent/trace-item";
import type { ThreadTurn } from "../../evals/tenant-agent/types";
import { toModelMessages } from "@/tenant-agent/prompt";
import type { GeneratedReply } from "@/tenant-agent/reply-model";
import {
  generationEvent,
  generationSpanId,
  type ReplyTraceContext,
  toolSpanEvent,
  turnOutcomeEvent,
} from "@/tenant-agent/reply-traces";
import { TEST_CASES } from "./tenant-agent-cases";

const CTX: ReplyTraceContext = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  conversationId: "33333333-3333-4333-8333-333333333333",
  messageId: "44444444-4444-4444-8444-444444444444",
  unitId: "22222222-2222-4222-8222-222222222222",
  runId: "run-1",
  prompt: { name: "guest-reply-agent", version: 7 },
  environment: "production",
};

const THREAD: ThreadTurn[] = [
  { role: "guest", content: "Hello, we arrive on Friday." },
  { role: "assistant", content: "The host has been asked. We'll email you when they answer." },
  { role: "host", content: "Parking is in the yard behind the house." },
];
const QUESTION = "Which spot is ours?";
const SYSTEM = "You are the assistant of Casa Azul.\n<facts>\nUnit: Room\n</facts>";

function reply(overrides: Partial<GeneratedReply>): GeneratedReply {
  return {
    text: "",
    toolCalls: [],
    availabilityClaims: null,
    truncated: false,
    model: "deepseek/deepseek-v4-pro",
    inputTokens: 100,
    outputTokens: 10,
    costUsd: 0.0001,
    startedAt: "2026-12-30T09:00:00.000Z",
    finishedAt: "2026-12-30T09:00:01.000Z",
    ...overrides,
  };
}

// The events guest-reply.ts sends for a turn with one search and one reply call.
async function traceEvents({ bookingLinks = false } = {}): Promise<TraceEvent[]> {
  const messages = toModelMessages([...THREAD, { role: "guest", content: QUESTION }]);
  const searchCall = {
    toolCallId: "call-1",
    toolName: "search_knowledge_base",
    input: { query: "parking spot" },
  };
  const first = await generationEvent({
    ctx: CTX,
    stepId: "model-call-0",
    attempt: 0,
    toolChoice: "any",
    willRetry: true,
    bookingLinks,
    system: SYSTEM,
    messages,
    outcome: { ok: true, reply: reply({ toolCalls: [searchCall] }) },
  });
  const withTool: ModelMessage[] = [
    ...messages,
    { role: "assistant", content: [{ type: "tool-call", ...searchCall }] },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "call-1",
          toolName: "search_knowledge_base",
          output: { type: "text", value: "Parking: spot 3 is yours." },
        },
      ],
    },
  ];
  const second = await generationEvent({
    ctx: CTX,
    stepId: "model-call-1",
    attempt: 0,
    toolChoice: "any",
    willRetry: true,
    bookingLinks,
    system: SYSTEM,
    messages: withTool,
    outcome: {
      ok: true,
      reply: reply({
        text: "Spot 7.",
        model: "deepseek/deepseek-v4-flash",
        startedAt: "2026-12-30T09:00:02.000Z",
        finishedAt: "2026-12-30T09:00:03.000Z",
      }),
    },
  });
  const tool = toolSpanEvent(CTX, {
    stepId: "search-0-0",
    ...searchCall,
    output: "Parking: spot 3 is yours.",
    parentId: generationSpanId(CTX, "model-call-0", 0),
    guard: false,
    timestamp: "2026-12-30T09:00:01.000Z",
  });
  const outcome = turnOutcomeEvent(CTX, {
    replyId: "55555555-5555-4555-8555-555555555555",
    guestMessage: QUESTION,
    replyText: "Spot 7.",
    outcome: "sent",
    escalated: false,
    heldReason: null,
    rounds: 2,
    toolCalls: 1,
    totalCostUsd: 0.0002,
    startedAt: "2026-12-30T09:00:00.000Z",
    finishedAt: "2026-12-30T09:00:04.000Z",
  });
  // PostHog returns the newest first.
  return [outcome, tool, second, first];
}

const OPTIONS = {
  category: "golden" as const,
  description: "Production: the agent named spot 7, the knowledge base says spot 3.",
  checks: { mustSearch: true, escalation: "answer" as const, mustInclude: ["3"] },
};

describe("traceToDatasetItem", () => {
  it("turns a reply trace into a production item of the dataset shape", async () => {
    const item = traceToDatasetItem(await traceEvents(), OPTIONS);
    expect(item).toEqual({
      client_item_id: `production-${CTX.messageId}`,
      input: {
        messages: [
          { role: "user", content: "Hello, we arrive on Friday." },
          {
            role: "assistant",
            content: "The host has been asked. We'll email you when they answer.",
          },
          { role: "assistant", content: "Host: Parking is in the yard behind the house." },
          { role: "user", content: QUESTION },
        ],
        context: {
          tenant: CTX.tenantId,
          unit: CTX.unitId,
          bookingLinks: false,
          now: "2026-12-30T09:00:00.000Z",
        },
      },
      expected_output: { checks: OPTIONS.checks },
      metadata: {
        category: "golden",
        description: OPTIONS.description,
        source: "production",
        message_id: CTX.messageId,
        prompt_version: 7,
        model: "deepseek/deepseek-v4-flash",
        ...deriveCoverage(OPTIONS.checks),
      },
    });
    // No system prompt, no tool call, no tool result in the item.
    expect(JSON.stringify(item)).not.toContain("<facts>");
    expect(JSON.stringify(item)).not.toContain("spot 3 is yours");
  });

  it("gives the same messages a fixture item has for the same thread", async () => {
    const item = traceToDatasetItem(await traceEvents(), OPTIONS);
    expect(item.input.messages).toEqual(caseMessages(THREAD, QUESTION));

    // With a fixture context instead of the tenant, the item runs as a case with the same thread.
    const asFixture = parseDatasetItem({
      ...item,
      input: {
        messages: item.input.messages,
        context: {
          fixture: "one-room",
          property: "casa-azul",
          unit: "room",
          bookingLinks: false,
          now: item.input.context.now,
        },
      },
      metadata: { category: "golden", description: "x", source: "fixture" },
      created_at: "2026-12-30T10:00:00Z",
    });
    expect(asFixture.kind).toBe("case");
    if (asFixture.kind === "case") {
      expect(asFixture.evalCase.thread).toEqual(THREAD);
      expect(asFixture.evalCase.question).toBe(QUESTION);
    }
  });

  it("reads as a production item, which the runner skips", async () => {
    const item = traceToDatasetItem(await traceEvents(), OPTIONS);
    expect(parseDatasetItem({ ...item, created_at: "2026-12-30T10:00:00Z" })).toEqual({
      kind: "production",
      id: `production-${CTX.messageId}`,
      tenant: CTX.tenantId,
      unit: CTX.unitId,
    });
  });

  it("takes bookingLinks from the generation, or from the option for older traces", async () => {
    const events = await traceEvents({ bookingLinks: true });
    expect(traceToDatasetItem(events, OPTIONS).input.context.bookingLinks).toBe(true);

    const older = events.map((event) => {
      const { booking_links: _dropped, ...properties } = event.properties;
      return { ...event, properties };
    });
    expect(() => traceToDatasetItem(older, OPTIONS)).toThrow("pass bookingLinks");
    expect(
      traceToDatasetItem(older, { ...OPTIONS, bookingLinks: false }).input.context.bookingLinks,
    ).toBe(false);
  });

  it("refuses a trace without a model call", async () => {
    const events = (await traceEvents()).filter((event) => event.event !== "$ai_generation");
    expect(() => traceToDatasetItem(events, OPTIONS)).toThrow("has no $ai_generation");
  });

  it("refuses events of two traces and a guest message that does not match", async () => {
    const events = await traceEvents();
    const other = events.map((event, index) =>
      index === 0
        ? { ...event, properties: { ...event.properties, $ai_trace_id: "another-message" } }
        : event,
    );
    expect(() => traceToDatasetItem(other, OPTIONS)).toThrow("more than one trace");

    const changed = events.map((event) =>
      event.properties.$ai_span_name === "turn_outcome"
        ? { ...event, properties: { ...event.properties, $ai_input_state: "Something else?" } }
        : event,
    );
    expect(() => traceToDatasetItem(changed, OPTIONS)).toThrow("not the turn's guest message");
  });

  it("refuses checks the reader would reject", async () => {
    const checks = { ...OPTIONS.checks, mustInclud: ["3"] } as unknown as typeof OPTIONS.checks;
    await expect(
      (async () => traceToDatasetItem(await traceEvents(), { ...OPTIONS, checks }))(),
    ).rejects.toThrow("malformed");
  });
});

describe("the dataset messages and the trace's $ai_input", () => {
  it.each(TEST_CASES.map((evalCase) => [evalCase.id, evalCase] as const))(
    "%s: the messages are the trace input without the system message",
    async (_id, evalCase) => {
      const thread = evalCase.thread ?? [];
      const event = await generationEvent({
        ctx: CTX,
        stepId: "model-call-0",
        attempt: 0,
        toolChoice: "any",
        willRetry: true,
        bookingLinks: false,
        system: SYSTEM,
        messages: toModelMessages([...thread, { role: "guest", content: evalCase.question }]),
        outcome: { ok: true, reply: reply({ text: "ok" }) },
      });
      const input = event.properties.$ai_input as unknown[];
      expect(input[0]).toEqual({ role: "system", content: SYSTEM });
      expect(input.slice(1)).toEqual(caseMessages(thread, evalCase.question));
    },
  );
});
