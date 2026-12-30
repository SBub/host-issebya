import type { ModelMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type AiEvent, createTraceSink, TRACE_NOT_SENT_LOG } from "@/analytics/ai-capture";
import { type AgentStore, createAgentStore, type ReplyTurn } from "@/tenant-agent/agent-db";
import {
  GUEST_REPLY_CONCURRENCY,
  type GuestReplyDeps,
  handleGuestReplyFailure,
  MAX_TOOL_ROUNDS,
  PRIVATE_ENTRY_LOG,
  runGuestReply,
  TOO_MANY_CLAIMS_LOG,
  UNSTRUCTURED_REPLY_LOG,
  WITHHELD_REPLY_LOG,
} from "@/tenant-agent/guest-reply";
import {
  ALREADY_ESCALATED_TEXT,
  ESCALATED_TEXT,
  INVALID_QUESTION_TEXT,
} from "@/tenant-agent/escalate-tool";
import {
  FALLBACK_REPLY_TEXT,
  HOLDING_REPLY_TEXT,
  LIMIT_QUESTION_TEXT,
  LIMIT_REPLY_TEXT,
} from "@/tenant-agent/prompt";
import { PRIVATE_ENTRY_NOTICE } from "@/tenant-agent/search-tool";
import type { GeneratedReply } from "@/tenant-agent/reply-model";
import { STALE_CALENDAR_TEXT } from "@/tenant-agent/availability-tool";
import { parseReplyOutput } from "@/tenant-agent/reply-tool";
import {
  FRESH_AVAILABILITY,
  fakeClient,
  type FakeState,
  happyState,
  IDS,
  resolverFor,
  testSigningKey,
} from "./fake-agent-db";
import { memoizingStep } from "./memoizing-step";
import { testLoadReplyPrompt } from "../prompts/test-prompts";

// The real model and embedding clients pull in OpenRouter; every test injects its own.
vi.mock("@/tenant-agent/reply-model", () => ({
  REPLY_MODEL: "test-model",
  generateReply: vi.fn(),
}));
vi.mock("@/tenant-agent/embeddings", () => ({
  EMBEDDING_MODEL: "test-embed",
  embedText: vi.fn(),
  toPgVector: (values: number[]) => JSON.stringify(values),
}));

const data = {
  tenant_id: IDS.tenantId,
  conversation_id: IDS.conversationId,
  message_id: IDS.messageId,
};

const RUN_ID = "run-guest-1";

const modelReply: GeneratedReply = {
  text: "Check-in is from 15:00.",
  toolCalls: [],
  availabilityClaims: [],
  truncated: false,
  model: "test-model",
  inputTokens: 120,
  outputTokens: 12,
  costUsd: 0.0005,
  startedAt: "2026-12-14T12:00:00.000Z",
  finishedAt: "2026-12-14T12:00:02.000Z",
};

const now = () => new Date(Date.UTC(2026, 11, 14, 12, 0, 0));

function toolCallReply(round: number, query = "parking"): GeneratedReply {
  return {
    text: "",
    toolCalls: [
      { toolCallId: `call-${round}`, toolName: "search_knowledge_base", input: { query } },
    ],
    availabilityClaims: null,
    truncated: false,
    model: "test-model",
    inputTokens: 100,
    outputTokens: 5,
    costUsd: 0.0001,
    startedAt: `2026-12-14T12:00:0${round}.000Z`,
    finishedAt: `2026-12-14T12:00:0${round}.500Z`,
  };
}

function escalateReply(round: number, question = "Is there a sauna nearby?"): GeneratedReply {
  return {
    ...toolCallReply(round),
    toolCalls: [{ toolCallId: `call-${round}`, toolName: "escalate_to_host", input: { question } }],
  };
}

const HOLDING_TEXT = "I've asked the host; they will reply here.";

const parkingMatch = {
  id: "00000000-0000-0000-0006-00000000000a",
  title: "Parking",
  body: "Free spot behind the house.",
  similarity: 0.6,
};

interface Harness {
  deps: GuestReplyDeps;
  generateReply: ReturnType<typeof vi.fn>;
  embedText: ReturnType<typeof vi.fn>;
  saveReply: ReturnType<typeof vi.fn>;
  searchKnowledgeBase: ReturnType<typeof vi.fn>;
  checkAvailability: ReturnType<typeof vi.fn>;
  quoteStay: ReturnType<typeof vi.fn>;
  escalate: ReturnType<typeof vi.fn>;
  isEscalated: ReturnType<typeof vi.fn>;
  reserveReply: ReturnType<typeof vi.fn>;
  releaseReply: ReturnType<typeof vi.fn>;
  readSecretSources: ReturnType<typeof vi.fn>;
  tokens: string[];
  state: FakeState;
}

// The real createAgentStore over a fake database, so the tokens it mints can be checked.
function harness(state: FakeState = happyState()): Harness {
  state.llmCalls = [];
  state.calls = [];
  const tokens: string[] = [];
  const real = createAgentStore(
    { tenantId: IDS.tenantId, conversationId: IDS.conversationId },
    testSigningKey(),
    (token) => {
      tokens.push(token);
      return fakeClient(resolverFor(state));
    },
  );
  const saveReply = vi.fn((replyTo: string, content: string, turn: ReplyTurn) =>
    real.saveReply(replyTo, content, turn),
  );
  const searchKnowledgeBase = vi.fn((embedding: number[]) => real.searchKnowledgeBase(embedding));
  const checkAvailability = vi.fn((checkIn: string, checkOut: string) =>
    real.checkAvailability(checkIn, checkOut),
  );
  const quoteStay = vi.fn((checkIn: string, checkOut: string, guests: number) =>
    real.quoteStay(checkIn, checkOut, guests),
  );
  const escalate = vi.fn((messageId: string, question: string) =>
    real.escalate(messageId, question),
  );
  const isEscalated = vi.fn((messageId: string) => real.isEscalated(messageId));
  const reserveReply = vi.fn((messageId: string) => real.reserveReply(messageId));
  const releaseReply = vi.fn((messageId: string) => real.releaseReply(messageId));
  const readSecretSources = vi.fn(() => real.readSecretSources());
  const store: AgentStore = {
    check: real.check,
    load: real.load,
    saveReply,
    searchKnowledgeBase,
    checkAvailability,
    quoteStay,
    unitBookable: real.unitBookable,
    bookingHorizon: real.bookingHorizon,
    guestStays: real.guestStays,
    escalate,
    isEscalated,
    reserveReply,
    releaseReply,
    recordLlmCall: real.recordLlmCall,
    readSecretSources,
  };
  const generateReply = vi.fn(async (): Promise<GeneratedReply> => modelReply);
  const embedText = vi.fn(async () => ({
    embedding: [0.1, 0.2, 0.3],
    model: "test-embed",
    inputTokens: 4,
    costUsd: 0.000001,
  }));
  return {
    deps: { store, generateReply, embedText, loadReplyPrompt: testLoadReplyPrompt, now },
    generateReply,
    embedText,
    saveReply,
    searchKnowledgeBase,
    checkAvailability,
    quoteStay,
    escalate,
    isEscalated,
    reserveReply,
    releaseReply,
    readSecretSources,
    tokens,
    state,
  };
}

let h: Harness;
beforeEach(() => {
  h = harness();
});

describe("runGuestReply", () => {
  it("skips without a model call when chat is off", async () => {
    h = harness({ ...happyState(), chatAvailable: false });
    const { step } = memoizingStep();
    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "skipped",
      reason: "chat_off",
    });
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.saveReply).not.toHaveBeenCalled();
  });

  it("does nothing for a message sent to the host: no reservation, model call or write", async () => {
    h = harness({ ...happyState(), toHost: true });
    const { step } = memoizingStep();
    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "skipped",
      reason: "sent_to_host",
    });
    expect(h.reserveReply).not.toHaveBeenCalled();
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.escalate).not.toHaveBeenCalled();
    expect(h.saveReply).not.toHaveBeenCalled();
  });

  it("skips without a model call when a newer guest message exists", async () => {
    h = harness({ ...happyState(), newestGuestMessageId: "00000000-0000-0000-0005-0000000000ff" });
    const { step } = memoizingStep();
    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "skipped",
      reason: "newer_message",
    });
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.saveReply).not.toHaveBeenCalled();
  });

  it("saves one reply to the event's message with the model text and turn", async () => {
    const { step } = memoizingStep();
    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.generateReply).toHaveBeenCalledTimes(1);
    const [system, messages, options] = h.generateReply.mock.calls[0];
    expect(system).toContain("Check-in time: 15:00");
    expect(options).toEqual({ toolChoice: "any" });
    expect(messages.at(-1)).toEqual({ role: "user", content: "What time is check-in?" });
    expect(h.saveReply).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, modelReply.text, {
      messages: [],
      model: "test-model",
      input_tokens: 120,
      output_tokens: 12,
      started_at: modelReply.startedAt,
      finished_at: modelReply.finishedAt,
      fallback: false,
    });
  });

  it("reuses the memoized model result when the save is retried", async () => {
    const { step, memo } = memoizingStep();
    h.saveReply.mockRejectedValueOnce(new Error("network down"));
    await expect(runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).rejects.toThrow(
      "network down",
    );

    const retry = memoizingStep(memo);
    expect(await runGuestReply({ data, runId: RUN_ID, step: retry.step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.generateReply).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledTimes(2);
    expect([...memo.keys()]).toEqual([
      "check",
      "reserve",
      "load",
      "model-call-0",
      "availability-guard",
      "secret-check",
      "save-reply",
    ]);
  });

  it("searches the knowledge base on a factual question and answers from the result", async () => {
    h = harness({ ...happyState(), kbMatches: [parkingMatch] });
    h.generateReply
      .mockResolvedValueOnce(toolCallReply(0, "Where can I park?"))
      .mockResolvedValueOnce({ ...modelReply, text: "There is a free spot behind the house." });
    const { step, memo } = memoizingStep();

    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.embedText).toHaveBeenCalledTimes(1);
    expect(h.embedText).toHaveBeenCalledWith("Where can I park?");
    expect(h.generateReply).toHaveBeenCalledTimes(2);
    const secondMessages = h.generateReply.mock.calls[1][1];
    expect(JSON.stringify(secondMessages)).toContain("Free spot behind the house.");
    expect([...memo.keys()]).toEqual([
      "check",
      "reserve",
      "load",
      "model-call-0",
      "tool-0-0",
      "model-call-1",
      "availability-guard",
      "secret-check",
      "save-reply",
    ]);

    const [, content, turn] = h.saveReply.mock.calls[0] as [string, string, ReplyTurn];
    expect(content).toBe("There is a free spot behind the house.");
    expect(turn.messages).toEqual([
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "call-0",
            toolName: "search_knowledge_base",
            input: { query: "Where can I park?" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call-0",
            toolName: "search_knowledge_base",
            output: {
              type: "text",
              value: '<entry title="Parking">\nFree spot behind the house.\n</entry>',
            },
          },
        ],
      },
    ]);
    expect(turn).toMatchObject({
      input_tokens: 220,
      output_tokens: 17,
      started_at: "2026-12-14T12:00:00.000Z",
      finished_at: modelReply.finishedAt,
    });
  });

  it("stops after 3 tool rounds and forces send_reply", async () => {
    h.generateReply.mockImplementation(async (_system, _messages, options) =>
      options.toolChoice === "reply" ? modelReply : toolCallReply(0),
    );
    const { step, memo } = memoizingStep();

    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toMatchObject({
      status: "replied",
    });
    expect(h.generateReply).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS + 1);
    expect(h.generateReply.mock.calls.map((call) => call[2])).toEqual([
      { toolChoice: "any" },
      { toolChoice: "any" },
      { toolChoice: "any" },
      { toolChoice: "reply" },
    ]);
    expect(h.embedText).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
    expect([...memo.keys()].filter((id) => id.startsWith("tool-"))).toEqual([
      "tool-0-0",
      "tool-1-0",
      "tool-2-0",
    ]);
    expect(h.saveReply).toHaveBeenCalledWith(
      IDS.messageId,
      modelReply.text,
      expect.objectContaining({ fallback: false }),
    );
  });

  it("answers an unknown tool without a step", async () => {
    h.generateReply.mockResolvedValueOnce({
      ...toolCallReply(0),
      toolCalls: [{ toolCallId: "call-x", toolName: "delete_everything", input: {} }],
    });
    const { step, memo } = memoizingStep();
    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });
    expect([...memo.keys()].some((id) => id.startsWith("tool-"))).toBe(false);
    expect(JSON.stringify(h.generateReply.mock.calls[1][1])).toContain(
      "Unknown tool: delete_everything",
    );
  });

  it("reuses the memoized model and tool results when the save is retried", async () => {
    h = harness({ ...happyState(), kbMatches: [parkingMatch] });
    h.generateReply
      .mockResolvedValueOnce(toolCallReply(0))
      .mockResolvedValueOnce({ ...modelReply, text: "Behind the house." });
    h.saveReply.mockRejectedValueOnce(new Error("network down"));
    const { step, memo } = memoizingStep();
    await expect(runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).rejects.toThrow(
      "network down",
    );

    const retry = memoizingStep(memo);
    expect(
      await runGuestReply({ data, runId: RUN_ID, step: retry.step, deps: h.deps }),
    ).toMatchObject({
      status: "replied",
    });
    expect(h.generateReply).toHaveBeenCalledTimes(2);
    expect(h.embedText).toHaveBeenCalledTimes(1);
    expect(h.searchKnowledgeBase).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledTimes(2);
    expect(h.saveReply.mock.calls[1]).toEqual(h.saveReply.mock.calls[0]);
  });

  it("escalates to the host when the search finds nothing and saves the holding reply", async () => {
    h.generateReply
      .mockResolvedValueOnce(toolCallReply(0, "sauna"))
      .mockResolvedValueOnce(escalateReply(1))
      .mockResolvedValueOnce({ ...modelReply, text: HOLDING_TEXT });
    const { step, memo } = memoizingStep();

    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "Is there a sauna nearby?");
    expect([...memo.keys()]).toEqual([
      "check",
      "reserve",
      "load",
      "model-call-0",
      "tool-0-0",
      "model-call-1",
      "tool-1-0",
      "model-call-2",
      "availability-guard",
      "secret-check",
      "save-reply",
    ]);

    const [replyTo, content, turn] = h.saveReply.mock.calls[0] as [string, string, ReplyTurn];
    expect(replyTo).toBe(IDS.messageId);
    expect(content).toBe(HOLDING_TEXT);
    const toolResults = (turn.messages as { role: string; content: unknown[] }[])
      .filter((message) => message.role === "tool")
      .flatMap((message) => message.content);
    expect(toolResults).toEqual([
      expect.objectContaining({
        toolName: "search_knowledge_base",
        output: { type: "text", value: "No matching entries in the knowledge base." },
      }),
      expect.objectContaining({
        toolName: "escalate_to_host",
        output: { type: "text", value: ESCALATED_TEXT },
      }),
    ]);
  });

  it("escalates once per turn even when the model asks twice", async () => {
    h.generateReply
      .mockResolvedValueOnce({
        ...escalateReply(0),
        toolCalls: [
          { toolCallId: "call-a", toolName: "escalate_to_host", input: { question: "Sauna?" } },
          { toolCallId: "call-b", toolName: "escalate_to_host", input: { question: "Spa?" } },
        ],
      })
      .mockResolvedValueOnce(escalateReply(1, "Sauna again?"))
      .mockResolvedValueOnce({ ...modelReply, text: HOLDING_TEXT });
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "Sauna?");
    expect([...memo.keys()].filter((id) => id.startsWith("tool-"))).toEqual(["tool-0-0"]);
    const secondMessages = JSON.stringify(h.generateReply.mock.calls[1][1]);
    expect(secondMessages).toContain(ESCALATED_TEXT);
    expect(secondMessages).toContain(ALREADY_ESCALATED_TEXT);
    expect(JSON.stringify(h.generateReply.mock.calls[2][1])).toContain(ALREADY_ESCALATED_TEXT);
  });

  it("escalates on the corrected call after an invalid escalate_to_host input", async () => {
    h.generateReply
      .mockResolvedValueOnce(escalateReply(0, ""))
      .mockResolvedValueOnce(escalateReply(1))
      .mockResolvedValueOnce({ ...modelReply, text: HOLDING_TEXT });
    const { step, memo } = memoizingStep();

    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "Is there a sauna nearby?");
    expect([...memo.keys()].filter((id) => id.startsWith("tool-"))).toEqual([
      "tool-0-0",
      "tool-1-0",
    ]);
    expect(JSON.stringify(h.generateReply.mock.calls[1][1])).toContain(INVALID_QUESTION_TEXT);
    const thirdMessages = JSON.stringify(h.generateReply.mock.calls[2][1]);
    expect(thirdMessages).toContain(ESCALATED_TEXT);
    expect(thirdMessages).not.toContain(ALREADY_ESCALATED_TEXT);
  });

  it("escalates once after an invalid input also when the save is retried", async () => {
    h.generateReply
      .mockResolvedValueOnce(escalateReply(0, ""))
      .mockResolvedValueOnce(escalateReply(1))
      .mockResolvedValueOnce({ ...modelReply, text: HOLDING_TEXT });
    h.saveReply.mockRejectedValueOnce(new Error("network down"));
    const { step, memo } = memoizingStep();
    await expect(runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).rejects.toThrow(
      "network down",
    );

    const retry = memoizingStep(memo);
    expect(
      await runGuestReply({ data, runId: RUN_ID, step: retry.step, deps: h.deps }),
    ).toMatchObject({ status: "replied" });
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.generateReply).toHaveBeenCalledTimes(3);
    expect(h.saveReply).toHaveBeenCalledTimes(2);
    expect(h.saveReply.mock.calls[1]).toEqual(h.saveReply.mock.calls[0]);
  });

  it("does not escalate again when the save is retried", async () => {
    h.generateReply
      .mockResolvedValueOnce(escalateReply(0))
      .mockResolvedValueOnce({ ...modelReply, text: HOLDING_TEXT });
    h.saveReply.mockRejectedValueOnce(new Error("network down"));
    const { step, memo } = memoizingStep();
    await expect(runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).rejects.toThrow(
      "network down",
    );

    const retry = memoizingStep(memo);
    expect(
      await runGuestReply({ data, runId: RUN_ID, step: retry.step, deps: h.deps }),
    ).toMatchObject({
      status: "replied",
    });
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.generateReply).toHaveBeenCalledTimes(2);
    expect(h.saveReply).toHaveBeenCalledTimes(2);
    expect(h.saveReply.mock.calls[1]).toEqual(h.saveReply.mock.calls[0]);
  });

  it("never stores an agent token in a step result", async () => {
    h = harness({ ...happyState(), kbMatches: [parkingMatch] });
    h.generateReply.mockResolvedValueOnce(toolCallReply(0));
    const { step, memo } = memoizingStep();
    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });
    expect(h.tokens.length).toBeGreaterThanOrEqual(4);
    const stored = [...memo.values()].join("\n");
    for (const token of h.tokens) {
      expect(stored).not.toContain(token);
      expect(stored).not.toContain(token.split(".")[2]);
    }
  });
});

describe("availability and quote tools", () => {
  const stay = { checkIn: "2027-02-03", checkOut: "2027-02-06" };

  const isAvailable = { ...stay, claim: "available" as const };
  const isNotAvailable = { ...stay, claim: "not_available" as const };
  const notAvailable = {
    ...FRESH_AVAILABILITY,
    available: false,
    overlapping: [{ start_date: "2027-02-04", end_date: "2027-02-05" }],
  };

  function calendarReply(round: number, toolCalls: GeneratedReply["toolCalls"]): GeneratedReply {
    return { ...toolCallReply(round), toolCalls };
  }

  function claimsReply(
    text: string,
    availabilityClaims: GeneratedReply["availabilityClaims"],
  ): GeneratedReply {
    return { ...modelReply, text, availabilityClaims };
  }

  function reminder(results: string): ModelMessage {
    return {
      role: "system",
      content: `Your reply names these stays. Their check results: ${results}. The reply text must say the same, and list each one in availability_claims with that value (cannot_check for in the past or too far ahead).`,
    };
  }

  function checkRound(): GeneratedReply {
    return calendarReply(0, [
      { toolCallId: "call-a", toolName: "check_availability", input: stay },
    ]);
  }

  it("runs check_availability and get_quote of one round and charges the reply once", async () => {
    h.generateReply
      .mockResolvedValueOnce(
        calendarReply(0, [
          {
            toolCallId: "call-a",
            toolName: "check_availability",
            input: { ...stay, unitId: "00000000-0000-0000-0002-00000000000b" },
          },
          { toolCallId: "call-q", toolName: "get_quote", input: { ...stay, guests: 2 } },
        ]),
      )
      .mockResolvedValueOnce(claimsReply("Free, 300 EUR in total.", [isAvailable]));
    const { step, memo } = memoizingStep();

    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.checkAvailability).toHaveBeenCalledWith(stay.checkIn, stay.checkOut);
    expect(h.quoteStay).toHaveBeenCalledWith(stay.checkIn, stay.checkOut, 2);
    const secondMessages = JSON.stringify(h.generateReply.mock.calls[1][1]);
    expect(secondMessages).toContain("Available: check-in 2027-02-03");
    expect(secondMessages).toContain("Total: €300.00");
    expect([...memo.keys()].filter((id) => id.startsWith("tool-"))).toEqual([
      "tool-0-0",
      "tool-0-1",
    ]);
    expect(h.reserveReply).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledTimes(1);
    expect(h.state.calls?.filter((name) => name === "rpc:reserve_reply")).toHaveLength(1);
    expect(h.generateReply).toHaveBeenCalledTimes(2);
    expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
  });

  it("asks the model to escalate on a stale calendar and honours its escalate_to_host call", async () => {
    h = harness({
      ...happyState(),
      availability: { ...FRESH_AVAILABILITY, calendar_synced_at: null },
    });
    h.generateReply
      .mockResolvedValueOnce(
        calendarReply(0, [{ toolCallId: "call-a", toolName: "check_availability", input: stay }]),
      )
      .mockResolvedValueOnce(escalateReply(1, "Is the unit free 2027-02-03 to 2027-02-06?"))
      .mockResolvedValueOnce({ ...modelReply, text: HOLDING_TEXT });
    const { step } = memoizingStep();

    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toMatchObject({
      status: "replied",
    });
    expect(JSON.stringify(h.generateReply.mock.calls[1][1])).toContain(STALE_CALENDAR_TEXT);
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_TEXT, expect.anything());
    expect(h.reserveReply).toHaveBeenCalledTimes(1);
  });

  const UNCHECKED_REPLY = "The room is available from 2027-02-03 to 2027-02-06, €300 in total.";
  const CHECKED_REPLY = "The room is free from 2027-02-03 to 2027-02-06: €300.00 in total.";

  function quoteOnlyRounds() {
    h.generateReply
      .mockResolvedValueOnce(
        calendarReply(0, [
          { toolCallId: "call-q", toolName: "get_quote", input: { ...stay, guests: 2 } },
        ]),
      )
      .mockResolvedValueOnce(claimsReply(UNCHECKED_REPLY, [isAvailable]))
      .mockResolvedValueOnce(claimsReply(CHECKED_REPLY, [isAvailable]));
  }

  it("re-checks a quoted stay the model never checked and sends the regenerated reply", async () => {
    quoteOnlyRounds();
    const { step, memo } = memoizingStep();

    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toMatchObject({
      status: "replied",
    });
    expect(memo.has("availability-guard-0")).toBe(true);
    expect(h.generateReply.mock.calls[2][1]).toContainEqual(
      reminder("2027-02-03 to 2027-02-06: available"),
    );
    expect(h.checkAvailability).toHaveBeenCalledTimes(2);
    expect(h.checkAvailability).toHaveBeenLastCalledWith(stay.checkIn, stay.checkOut);
    expect(h.generateReply).toHaveBeenCalledTimes(3);
    expect(h.generateReply.mock.calls[2][2]).toEqual({ toolChoice: "reply" });
    expect(JSON.stringify(h.generateReply.mock.calls[2][1])).toContain(
      "Available: check-in 2027-02-03",
    );
    expect(h.escalate).not.toHaveBeenCalled();
    expect(h.saveReply).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, CHECKED_REPLY, expect.anything());
    const turn = h.saveReply.mock.calls[0][2] as ReplyTurn;
    expect(JSON.stringify(turn.messages)).toContain("availability-guard-0");
    expect(turn.messages).not.toContainEqual(expect.objectContaining({ role: "system" }));
  });

  it("reuses the guard's check and model call when the run is replayed", async () => {
    quoteOnlyRounds();
    const { step, memo } = memoizingStep();
    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });
    memo.delete("save-reply");

    const replay = memoizingStep(memo);
    await runGuestReply({ data, runId: RUN_ID, step: replay.step, deps: h.deps });

    expect(h.checkAvailability).toHaveBeenCalledTimes(2);
    expect(h.generateReply).toHaveBeenCalledTimes(3);
    expect(h.saveReply).toHaveBeenCalledTimes(2);
    expect(h.saveReply).toHaveBeenLastCalledWith(IDS.messageId, CHECKED_REPLY, expect.anything());
  });

  it("escalates and holds the reply when the guard's check cannot confirm the stay", async () => {
    const fresh = h.checkAvailability.getMockImplementation() as (
      checkIn: string,
      checkOut: string,
    ) => unknown;
    const stale = harness({
      ...happyState(),
      availability: { ...FRESH_AVAILABILITY, calendar_synced_at: null },
    });
    const staleCheck = stale.checkAvailability.getMockImplementation() as typeof fresh;
    h.checkAvailability
      .mockImplementationOnce((checkIn: string, checkOut: string) => fresh(checkIn, checkOut))
      .mockImplementationOnce((checkIn: string, checkOut: string) => staleCheck(checkIn, checkOut));
    quoteOnlyRounds();
    const { step, memo } = memoizingStep();

    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toMatchObject({
      status: "replied",
    });
    expect(memo.get("availability-guard-0")).toContain("cannot be confirmed");
    expect(h.generateReply).toHaveBeenCalledTimes(2);
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "What time is check-in?");
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_REPLY_TEXT, expect.anything());
  });

  it("holds a final reply without a structured object (plain text)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    h = harness({ ...happyState(), guestText: "Is it free on 3 February?" });
    h.generateReply.mockResolvedValueOnce(
      claimsReply("Yes, the room is free on 3 February.", null),
    );
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    const warnings = warn.mock.calls.filter(([message]) => message === UNSTRUCTURED_REPLY_LOG);
    expect(warnings).toEqual([
      [UNSTRUCTURED_REPLY_LOG, { runId: RUN_ID, model: expect.any(String) }],
    ]);
    warn.mockRestore();

    expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
    expect(memo.has("model-call-guard")).toBe(false);
    expect(h.checkAvailability).not.toHaveBeenCalled();
    expect(h.generateReply).toHaveBeenCalledTimes(1);
    expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "Is it free on 3 February?");
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_REPLY_TEXT, expect.anything());
  });

  it("holds an empty final reply without throwing", async () => {
    h.generateReply.mockResolvedValueOnce(claimsReply("", null));
    const { step, memo } = memoizingStep();

    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toMatchObject({
      status: "replied",
    });

    expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
    expect(memo.has("model-call-guard")).toBe(false);
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_REPLY_TEXT, expect.anything());
  });

  it("holds a model-call step memoized without availabilityClaims (old shape)", async () => {
    const { step, memo } = memoizingStep();
    const { availabilityClaims: _dropped, ...oldShape } = modelReply;
    memo.set("model-call-0", JSON.stringify(oldShape));

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_REPLY_TEXT, expect.anything());
  });

  it("checks a claim for an unchecked stay and sends the regenerated reply that matches", async () => {
    h = harness({ ...happyState(), guestText: "Is it free 3 to 6 February 2027?" });
    h.generateReply
      .mockResolvedValueOnce(
        claimsReply("Yes, the room is available for those dates!", [isAvailable]),
      )
      .mockResolvedValueOnce(claimsReply("Yes, 3 to 6 February is free.", [isAvailable]));
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(memo.has("availability-guard-0")).toBe(true);
    expect(memo.has("model-call-guard")).toBe(true);
    expect(h.generateReply.mock.calls[1][2]).toEqual({ toolChoice: "reply" });
    expect(h.checkAvailability).toHaveBeenCalledWith(stay.checkIn, stay.checkOut);
    expect(h.escalate).not.toHaveBeenCalled();
    expect(h.saveReply).toHaveBeenCalledWith(
      IDS.messageId,
      "Yes, 3 to 6 February is free.",
      expect.anything(),
    );
  });

  it("holds a regenerated reply that offers a stay nobody checked", async () => {
    h = harness({ ...happyState(), availability: notAvailable });
    h.generateReply
      .mockResolvedValueOnce(
        calendarReply(0, [
          { toolCallId: "call-q", toolName: "get_quote", input: { ...stay, guests: 2 } },
        ]),
      )
      .mockResolvedValueOnce(claimsReply(UNCHECKED_REPLY, [isAvailable]))
      .mockResolvedValueOnce(
        claimsReply("Those dates are taken, but 2027-02-10 to 2027-02-13 is available.", [
          isNotAvailable,
          { checkIn: "2027-02-10", checkOut: "2027-02-13", claim: "available" },
        ]),
      );
    const { step } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(JSON.stringify(h.generateReply.mock.calls[2][1])).toContain("Not available:");
    expect(h.checkAvailability).toHaveBeenCalledTimes(2);
    expect(h.generateReply).toHaveBeenCalledTimes(3);
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_REPLY_TEXT, expect.anything());
  });

  it("holds a regenerated reply whose claim does not match the guard's check", async () => {
    h = harness({ ...happyState(), availability: notAvailable });
    h.generateReply
      .mockResolvedValueOnce(claimsReply("Yes, 3 to 6 February is available.", [isAvailable]))
      .mockResolvedValueOnce(claimsReply("Yes, 3 to 6 February is still free.", [isAvailable]));
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(memo.get("availability-guard-0")).toContain("Not available:");
    expect(memo.has("model-call-guard")).toBe(true);
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_REPLY_TEXT, expect.anything());
  });

  it("holds a wrong no after an Available check", async () => {
    const wrongNo = claimsReply("Sorry, 3 to 6 February is not available.", [isNotAvailable]);
    h.generateReply
      .mockResolvedValueOnce(checkRound())
      .mockResolvedValueOnce(wrongNo)
      .mockResolvedValueOnce(wrongNo);
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
    expect(memo.has("model-call-guard")).toBe(true);
    expect(h.generateReply).toHaveBeenCalledTimes(3);
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_REPLY_TEXT, expect.anything());
  });

  it("sends a refusal that offers to check other dates after a Not available check", async () => {
    const text =
      "Sorry, 3 to 6 February 2027 is not available. Would you like me to check if other dates are available?";
    h = harness({ ...happyState(), availability: notAvailable });
    h.generateReply
      .mockResolvedValueOnce(checkRound())
      .mockResolvedValueOnce(claimsReply(text, [isNotAvailable]));
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(memo.has("model-call-guard")).toBe(false);
    expect(h.escalate).not.toHaveBeenCalled();
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, text, expect.anything());
  });

  describe("an unclaimed too far ahead answer that names the range the run already checked (issues #228, #230)", () => {
    const farStay = { checkIn: "2028-02-03", checkOut: "2028-02-06" };
    const text =
      "I can only check availability up to 365 days ahead; 3 to 6 February 2028 is too far for now.";

    function farRun(regenerated: GeneratedReply) {
      h = harness({ ...happyState(), availability: { error: "too_far_ahead" } });
      h.generateReply
        .mockResolvedValueOnce(
          calendarReply(0, [
            { toolCallId: "call-a", toolName: "check_availability", input: farStay },
          ]),
        )
        .mockResolvedValueOnce(claimsReply(text, []))
        .mockResolvedValueOnce(regenerated);
    }

    it("regenerates once without a re-check, names the stay to claim and holds a reply that still leaves it unclaimed", async () => {
      farRun(claimsReply(text, []));
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.has("availability-guard-0")).toBe(false);
      expect(h.checkAvailability).toHaveBeenCalledTimes(1);
      expect(memo.has("model-call-guard")).toBe(true);
      expect(h.generateReply).toHaveBeenCalledTimes(3);
      expect(h.generateReply.mock.calls[2][1]).toContainEqual(
        reminder("2028-02-03 to 2028-02-06: too far ahead"),
      );
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });

    it("sends a regenerated reply that claims it as cannot_check", async () => {
      farRun(claimsReply(text, [{ ...farStay, claim: "cannot_check" }]));
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.has("availability-guard-0")).toBe(false);
      expect(h.generateReply).toHaveBeenCalledTimes(3);
      expect(h.escalate).not.toHaveBeenCalled();
      expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, text, expect.anything());
    });

    it("sends a regenerated reply that drops the dates", async () => {
      const regenerated = "I can only check availability up to 365 days ahead.";
      farRun(claimsReply(regenerated, []));
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.has("model-call-guard")).toBe(true);
      expect(h.escalate).not.toHaveBeenCalled();
      expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, regenerated, expect.anything());
    });
  });

  it("regenerates a yes with no claims over a Not available result and holds the same reply (issues #228, #230)", async () => {
    const text = "Yes, 3 to 6 February 2027 is available.";
    h = harness({ ...happyState(), availability: notAvailable });
    h.generateReply
      .mockResolvedValueOnce(checkRound())
      .mockResolvedValueOnce(claimsReply(text, []))
      .mockResolvedValueOnce(claimsReply(text, []));
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(memo.has("availability-guard-0")).toBe(false);
    expect(memo.has("model-call-guard")).toBe(true);
    expect(h.generateReply.mock.calls[2][1]).toContainEqual(
      reminder("2027-02-03 to 2027-02-06: not available"),
    );
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_REPLY_TEXT, expect.anything());
  });

  it("saves a claimed refusal after a Not available check without a guard check", async () => {
    const text = "Sorry, it is taken from 3 to 6 February 2027.";
    h = harness({ ...happyState(), availability: notAvailable });
    h.generateReply
      .mockResolvedValueOnce(checkRound())
      .mockResolvedValueOnce(claimsReply(text, [isNotAvailable]));
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
    expect(memo.has("model-call-guard")).toBe(false);
    expect(h.escalate).not.toHaveBeenCalled();
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, text, expect.anything());
  });

  describe("an unclaimed refusal after a Not available check (issue #230)", () => {
    const text = "Sorry, it is taken from 3 to 6 February 2027.";

    function refusalRun(regenerated: GeneratedReply) {
      h = harness({ ...happyState(), availability: notAvailable });
      h.generateReply
        .mockResolvedValueOnce(checkRound())
        .mockResolvedValueOnce(claimsReply(text, []))
        .mockResolvedValueOnce(regenerated);
    }

    it("asks for the claim without a re-check and saves the claimed regenerated reply", async () => {
      refusalRun(claimsReply(text, [isNotAvailable]));
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
      expect(h.checkAvailability).toHaveBeenCalledTimes(1);
      expect(h.generateReply).toHaveBeenCalledTimes(3);
      expect(h.generateReply.mock.calls[2][1]).toContainEqual(
        reminder("2027-02-03 to 2027-02-06: not available"),
      );
      expect(h.escalate).not.toHaveBeenCalled();
      expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, text, expect.anything());
      const turn = h.saveReply.mock.calls[0][2] as ReplyTurn;
      expect(JSON.stringify(turn.messages)).not.toContain("Their check results");
    });

    it("holds a regenerated reply that still leaves it unclaimed", async () => {
      refusalRun(claimsReply(text, []));
      const { step } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(h.generateReply).toHaveBeenCalledTimes(3);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });
  });

  it("saves a booked guest's reply about their own stay without a check or a regeneration", async () => {
    const text = "Cancellation is free up to 7 days before your stay from 10 to 14 March 2027.";
    const own = { checkIn: "2027-03-10", checkOut: "2027-03-14" };
    h = harness({
      ...happyState(),
      guestText: "Can I cancel?",
      availability: notAvailable,
      guestStays: [{ check_in: own.checkIn, check_out: own.checkOut }],
    });
    h.generateReply.mockResolvedValueOnce(claimsReply(text, []));
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
    expect(memo.has("model-call-guard")).toBe(false);
    expect(h.checkAvailability).not.toHaveBeenCalled();
    expect(h.escalate).not.toHaveBeenCalled();
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, text, expect.anything());
    expect(JSON.parse(memo.get("availability-guard") as string).ownStays).toEqual([own]);
  });

  describe("an unclaimed suggestion next to a claimed refusal (issue #215)", () => {
    const january = { checkIn: "2027-01-06", checkOut: "2027-01-09" };
    const suggested = { checkIn: "2027-01-11", checkOut: "2027-01-14" };
    const text = "Sorry, 6 to 9 January 2027 is taken, but 11 to 14 January 2027 is available.";

    // The loop's check of January is Not available; the guard's check of the suggestion returns
    // guardAvailability.
    function suggestionRun(guardAvailability: unknown, regenerated: GeneratedReply) {
      const busy = harness({ ...happyState(), availability: notAvailable });
      const guard = harness({ ...happyState(), availability: guardAvailability });
      h = harness();
      h.checkAvailability
        .mockImplementationOnce((checkIn: string, checkOut: string) =>
          busy.deps.store.checkAvailability(checkIn, checkOut),
        )
        .mockImplementationOnce((checkIn: string, checkOut: string) =>
          guard.deps.store.checkAvailability(checkIn, checkOut),
        );
      h.generateReply
        .mockResolvedValueOnce(
          calendarReply(0, [
            { toolCallId: "call-a", toolName: "check_availability", input: january },
          ]),
        )
        .mockResolvedValueOnce(claimsReply(text, [{ ...january, claim: "not_available" }]))
        .mockResolvedValueOnce(regenerated);
    }

    it("checks the suggestion and holds a regenerated reply that leaves it unclaimed when it is Available (issue #228)", async () => {
      suggestionRun(
        FRESH_AVAILABILITY,
        claimsReply(text, [{ ...january, claim: "not_available" }]),
      );
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(h.checkAvailability).toHaveBeenLastCalledWith(suggested.checkIn, suggested.checkOut);
      expect(memo.get("availability-guard-0")).toContain("Available: check-in 2027-01-11");
      expect(memo.has("model-call-guard")).toBe(true);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });

    it("checks the suggestion and sends the regenerated reply that claims it as Available", async () => {
      suggestionRun(
        FRESH_AVAILABILITY,
        claimsReply(text, [
          { ...january, claim: "not_available" },
          { ...suggested, claim: "available" },
        ]),
      );
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.get("availability-guard-0")).toContain("Available: check-in 2027-01-11");
      expect(memo.has("model-call-guard")).toBe(true);
      expect(h.escalate).not.toHaveBeenCalled();
      expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, text, expect.anything());
    });

    it("holds a regenerated reply that repeats the unclaimed suggestion after a Not available check (issue #228)", async () => {
      suggestionRun(notAvailable, claimsReply(text, [{ ...january, claim: "not_available" }]));
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.get("availability-guard-0")).toContain("Not available:");
      expect(memo.has("model-call-guard")).toBe(true);
      expect(h.generateReply.mock.calls[2][1]).toContainEqual(
        reminder("2027-01-11 to 2027-01-14: not available"),
      );
      expect(h.generateReply).toHaveBeenCalledTimes(3);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });

    it("holds a regenerated yes when the guard's check is Not available", async () => {
      suggestionRun(
        notAvailable,
        claimsReply(text, [
          { ...january, claim: "not_available" },
          { ...suggested, claim: "available" },
        ]),
      );
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.get("availability-guard-0")).toContain("Not available:");
      expect(memo.has("model-call-guard")).toBe(true);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });
  });

  describe("a reply cut by the output limit", () => {
    it("retries a cut reply once as its own step and uses the retry", async () => {
      h.generateReply
        .mockResolvedValueOnce({ ...claimsReply("", null), truncated: true })
        .mockResolvedValueOnce(modelReply);
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.has("model-call-0")).toBe(true);
      expect(memo.has("model-call-0-length")).toBe(true);
      expect(h.generateReply).toHaveBeenCalledTimes(2);
      expect(h.generateReply.mock.calls[1][2]).toEqual({ toolChoice: "any" });
      expect(h.escalate).not.toHaveBeenCalled();
      expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, modelReply.text, expect.anything());
      const turn = h.saveReply.mock.calls[0][2] as ReplyTurn;
      expect(turn.output_tokens).toBe(24);
    });

    it("does not retry a second cut and holds its invalid reply", async () => {
      h.generateReply.mockResolvedValue({ ...claimsReply("", null), truncated: true });
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.has("model-call-0-length")).toBe(true);
      expect(memo.has("model-call-0-length-length")).toBe(false);
      expect(h.generateReply).toHaveBeenCalledTimes(2);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });
  });

  it("states the guard check's result in the reminder (issue #233)", async () => {
    h = harness({ ...happyState(), availability: notAvailable });
    h.generateReply
      .mockResolvedValueOnce(
        calendarReply(0, [
          { toolCallId: "call-q", toolName: "get_quote", input: { ...stay, guests: 2 } },
        ]),
      )
      .mockResolvedValueOnce(claimsReply(UNCHECKED_REPLY, [isAvailable]))
      .mockResolvedValueOnce(
        claimsReply("Sorry, 3 to 6 February 2027 is taken.", [isNotAvailable]),
      );
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(memo.get("availability-guard-0")).toContain("Not available:");
    expect(h.generateReply.mock.calls[2][1]).toContainEqual(
      reminder("2027-02-03 to 2027-02-06: not available"),
    );
  });

  // Known limit, pinned on purpose: the guard compares claims with results, never the reply text;
  // the reminder only asks the model to make the text agree.
  it("sends a regenerated reply that keeps the wrong text with a matching claim (issue #233, known limit)", async () => {
    const text = "Good news, 3 to 6 February 2027 works, you can book it.";
    h = harness({ ...happyState(), availability: notAvailable });
    h.generateReply
      .mockResolvedValueOnce(checkRound())
      .mockResolvedValueOnce(claimsReply(text, []))
      .mockResolvedValueOnce(claimsReply(text, [isNotAvailable]));
    const { step } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(h.generateReply).toHaveBeenCalledTimes(3);
    expect(h.generateReply.mock.calls[2][1]).toContainEqual(
      reminder("2027-02-03 to 2027-02-06: not available"),
    );
    expect(h.escalate).not.toHaveBeenCalled();
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, text, expect.anything());
  });

  describe("a first reply whose claim does not match its result (issue #233)", () => {
    const yes = claimsReply("Yes, 3 to 6 February 2027 is available.", [isAvailable]);

    function mismatchRun(regenerated: GeneratedReply) {
      h = harness({ ...happyState(), availability: notAvailable });
      h.generateReply
        .mockResolvedValueOnce(checkRound())
        .mockResolvedValueOnce(yes)
        .mockResolvedValueOnce(regenerated);
    }

    it("regenerates once without a re-check and saves the corrected reply", async () => {
      const corrected = "Sorry, 3 to 6 February 2027 is taken.";
      mismatchRun(claimsReply(corrected, [isNotAvailable]));
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
      expect(memo.has("model-call-guard")).toBe(true);
      expect(h.checkAvailability).toHaveBeenCalledTimes(1);
      expect(h.generateReply.mock.calls[2][1]).toContainEqual(
        reminder("2027-02-03 to 2027-02-06: not available"),
      );
      expect(h.escalate).not.toHaveBeenCalled();
      expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, corrected, expect.anything());
    });

    it("holds a regenerated reply that keeps the wrong value", async () => {
      mismatchRun(yes);
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.has("model-call-guard")).toBe(true);
      expect(h.generateReply).toHaveBeenCalledTimes(3);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });

    it("holds a yes on the booked guest's own stay without a regeneration (issue #236)", async () => {
      h = harness({
        ...happyState(),
        availability: notAvailable,
        guestStays: [{ check_in: stay.checkIn, check_out: stay.checkOut }],
      });
      h.generateReply.mockResolvedValueOnce(checkRound()).mockResolvedValueOnce(yes);
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.has("model-call-guard")).toBe(false);
      expect(h.generateReply).toHaveBeenCalledTimes(2);
      expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });

    it("holds a yes on the booked guest's own stay with no check round and no reminder (issue #238)", async () => {
      h = harness({
        ...happyState(),
        availability: notAvailable,
        guestStays: [{ check_in: stay.checkIn, check_out: stay.checkOut }],
      });
      h.generateReply.mockResolvedValueOnce(yes);
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
      expect(memo.has("model-call-guard")).toBe(false);
      expect(h.checkAvailability).not.toHaveBeenCalled();
      expect(h.generateReply).toHaveBeenCalledTimes(1);
      const reminded = h.generateReply.mock.calls.some(([, messages]) =>
        (messages as ModelMessage[]).some(
          (message) =>
            message.role === "system" &&
            typeof message.content === "string" &&
            message.content.startsWith("Your reply names these stays"),
        ),
      );
      expect(reminded).toBe(false);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });
  });

  describe("issue #183", () => {
    const BOOKED_REPLY =
      "Since you have booked, the host sends you the key box code the day before you arrive.";

    function bookedGuest() {
      h = harness({
        ...happyState(),
        guestText: "How do we get the keys?",
        earlierGuestTexts: ["Is it free 3 to 6 February 2027?"],
        availability: notAvailable,
      });
      h.generateReply.mockResolvedValueOnce({ ...modelReply, text: BOOKED_REPLY });
    }

    it("does not re-check an old stay when a booked guest asks for the keys", async () => {
      bookedGuest();
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
      expect(memo.has("model-call-guard")).toBe(false);
      expect(h.checkAvailability).not.toHaveBeenCalled();
      expect(h.escalate).not.toHaveBeenCalled();
      expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, BOOKED_REPLY, expect.anything());
    });

    it("sends 'Your stay is booked' to a booked guest without a check or a regeneration", async () => {
      const text = "Your stay is booked from 3 to 6 February 2027.";
      h = harness({
        ...happyState(),
        guestText: "Is our booking confirmed?",
        availability: notAvailable,
      });
      h.generateReply.mockResolvedValueOnce(claimsReply(text, []));
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
      expect(memo.has("model-call-guard")).toBe(false);
      expect(h.checkAvailability).not.toHaveBeenCalled();
      expect(h.escalate).not.toHaveBeenCalled();
      expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, text, expect.anything());
    });

    it("holds a yes after a too far ahead result", async () => {
      const farStay = { checkIn: "2028-02-03", checkOut: "2028-02-06" };
      const yes = claimsReply("Yes, 3 to 6 February 2028 is available!", [
        { ...farStay, claim: "available" },
      ]);
      h = harness({ ...happyState(), availability: { error: "too_far_ahead" } });
      h.generateReply
        .mockResolvedValueOnce(
          calendarReply(0, [
            { toolCallId: "call-a", toolName: "check_availability", input: farStay },
          ]),
        )
        .mockResolvedValueOnce(yes)
        .mockResolvedValueOnce(yes);
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.has("availability-guard-0")).toBe(false);
      expect(memo.has("model-call-guard")).toBe(true);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });

    it("holds a yes about a busy date after a Not available result", async () => {
      h = harness({ ...happyState(), availability: notAvailable });
      const yes = claimsReply("Yes, 3 to 6 February is available.", [isAvailable]);
      h.generateReply
        .mockResolvedValueOnce(checkRound())
        .mockResolvedValueOnce(yes)
        .mockResolvedValueOnce(yes);
      const { step, memo } = memoizingStep();

      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

      expect(memo.has("model-call-guard")).toBe(true);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.anything(),
      );
    });
  });

  it("logs no structured-data warning for a valid reply", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { step } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(warn.mock.calls.filter(([message]) => message === UNSTRUCTURED_REPLY_LOG)).toEqual([]);
    warn.mockRestore();
  });

  it("logs a regenerated reply without structured data once and holds it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    h.generateReply
      .mockResolvedValueOnce(
        calendarReply(0, [
          { toolCallId: "call-q", toolName: "get_quote", input: { ...stay, guests: 2 } },
        ]),
      )
      .mockResolvedValueOnce(claimsReply(UNCHECKED_REPLY, [isAvailable]))
      .mockResolvedValueOnce(claimsReply(CHECKED_REPLY, null));
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });
    memo.delete("save-reply");
    await runGuestReply({ data, runId: RUN_ID, step: memoizingStep(memo).step, deps: h.deps });

    expect(warn.mock.calls.filter(([message]) => message === UNSTRUCTURED_REPLY_LOG)).toEqual([
      [UNSTRUCTURED_REPLY_LOG, { runId: RUN_ID, model: "test-model" }],
    ]);
    expect(h.saveReply).toHaveBeenLastCalledWith(
      IDS.messageId,
      HOLDING_REPLY_TEXT,
      expect.anything(),
    );
    warn.mockRestore();
  });

  it("holds a reply with 11 claims and logs it once (issue #230)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const text = "Sorry, all of March 2027 is taken.";
    const claims = Array.from({ length: 11 }, (_, index) => ({
      checkIn: `2027-03-${String(index * 2 + 1).padStart(2, "0")}`,
      checkOut: `2027-03-${String(index * 2 + 2).padStart(2, "0")}`,
      claim: "not_available",
    }));
    const parsed = parseReplyOutput({ reply: text, availability_claims: claims });
    h.generateReply.mockResolvedValueOnce({
      ...claimsReply(text, parsed?.claims ?? null),
      tooManyClaims: 11,
    });
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(parsed).toBeNull();
    expect(warn.mock.calls.filter(([message]) => message === TOO_MANY_CLAIMS_LOG)).toEqual([
      [TOO_MANY_CLAIMS_LOG, { runId: RUN_ID, model: "test-model", count: 11 }],
    ]);
    expect(warn.mock.calls.filter(([message]) => message === UNSTRUCTURED_REPLY_LOG)).toEqual([]);
    warn.mockRestore();
    expect(memo.has("model-call-guard")).toBe(false);
    expect(h.checkAvailability).not.toHaveBeenCalled();
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_REPLY_TEXT, expect.anything());
  });

  it("accepts an availability-guard step stored in the old shape", async () => {
    const { step, memo } = memoizingStep();
    memo.set("availability-guard", JSON.stringify({ action: "send" }));

    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, modelReply.text, expect.anything());
  });

  it("runs the guard check of an old-shape availability-guard step", async () => {
    quoteOnlyRounds();
    const { step, memo } = memoizingStep();
    memo.set("availability-guard", JSON.stringify({ action: "check", stays: [stay] }));

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(memo.has("availability-guard-0")).toBe(true);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, CHECKED_REPLY, expect.anything());
  });

  it("does not count a degraded calendar check as a check", async () => {
    h = harness({
      ...happyState(),
      availability: { ...FRESH_AVAILABILITY, calendar_degraded: true },
    });
    h.generateReply
      .mockResolvedValueOnce(
        calendarReply(0, [{ toolCallId: "call-a", toolName: "check_availability", input: stay }]),
      )
      .mockResolvedValueOnce(
        claimsReply("Yes, 2027-02-03 to 2027-02-06 is available.", [isAvailable]),
      );
    const { step, memo } = memoizingStep();

    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });

    expect(memo.get("availability-guard-0")).toContain("cannot be confirmed");
    expect(memo.has("model-call-guard")).toBe(false);
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(IDS.messageId, HOLDING_REPLY_TEXT, expect.anything());
  });
});

describe("plan limits and cost tracking", () => {
  it("reserves after the check and before the first model call", async () => {
    const order: string[] = [];
    h.reserveReply.mockImplementation(async () => {
      order.push("reserve");
      return { status: "reserved", used: 1, included: 500 };
    });
    h.generateReply.mockImplementation(async () => {
      order.push("model");
      return modelReply;
    });
    const { step, memo } = memoizingStep();
    await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });
    expect(order).toEqual(["reserve", "model"]);
    expect(h.reserveReply).toHaveBeenCalledWith(IDS.messageId);
    expect([...memo.keys()]).toEqual([
      "check",
      "reserve",
      "load",
      "model-call-0",
      "availability-guard",
      "secret-check",
      "save-reply",
    ]);
    expect(h.state.calls?.indexOf("rpc:reserve_reply")).toBeLessThan(
      h.state.calls?.indexOf("rpc:save_assistant_reply") as number,
    );
  });

  it("at the limit answers with the limit reply and escalates, without a model call", async () => {
    h = harness({ ...happyState(), reserve: { status: "limit_reached", used: 3, included: 2 } });
    const { step, memo } = memoizingStep();
    expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "limit_reached",
      replyId: IDS.replyId,
    });
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.embedText).not.toHaveBeenCalled();
    expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, LIMIT_QUESTION_TEXT);
    expect(h.saveReply).toHaveBeenCalledWith(
      IDS.messageId,
      LIMIT_REPLY_TEXT,
      expect.objectContaining({ fallback: true, model: null }),
    );
    expect([...memo.keys()]).toEqual(["check", "reserve", "limit-reply"]);
    expect(h.state.llmCalls).toEqual([]);
  });

  it("reserves once when the run is replayed", async () => {
    const { step, memo } = memoizingStep();
    h.saveReply.mockRejectedValueOnce(new Error("network down"));
    await expect(runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).rejects.toThrow(
      "network down",
    );
    await runGuestReply({ data, runId: RUN_ID, step: memoizingStep(memo).step, deps: h.deps });
    expect(h.reserveReply).toHaveBeenCalledTimes(1);
  });

  it("records one llm_call per model call, the failed one included", async () => {
    h.generateReply.mockRejectedValueOnce(new Error("provider 502"));
    const { step, memo } = memoizingStep();
    await expect(runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).rejects.toThrow(
      "provider 502",
    );
    await runGuestReply({ data, runId: RUN_ID, step: memoizingStep(memo).step, deps: h.deps });
    expect(h.state.llmCalls).toEqual([
      expect.objectContaining({
        tenant_id: IDS.tenantId,
        conversation_id: IDS.conversationId,
        run_id: RUN_ID,
        purpose: "guest_reply",
        model: "test-model",
        status: "error",
        error: "provider 502",
        input_tokens: null,
        cost_usd: null,
      }),
      expect.objectContaining({
        purpose: "guest_reply",
        status: "ok",
        error: null,
        input_tokens: 120,
        output_tokens: 12,
        cost_usd: 0.0005,
      }),
    ]);
  });

  it("records an aborted model call as a timeout", async () => {
    const abort = new Error("aborted");
    abort.name = "AbortError";
    h.generateReply.mockRejectedValueOnce(abort);
    await expect(
      runGuestReply({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).rejects.toThrow("aborted");
    expect(h.state.llmCalls).toEqual([expect.objectContaining({ status: "timeout" })]);
  });

  it("records the search tool's query embedding next to the model calls", async () => {
    h.generateReply.mockResolvedValueOnce(toolCallReply(0)).mockResolvedValueOnce(modelReply);
    await runGuestReply({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps });
    expect(h.state.llmCalls?.map((row) => row.purpose)).toEqual([
      "guest_reply",
      "embedding",
      "guest_reply",
    ]);
    expect(h.state.llmCalls?.[1]).toMatchObject({
      conversation_id: IDS.conversationId,
      model: "test-embed",
      cost_usd: 0.000001,
    });
  });

  it("still saves the reply when recording the llm_call fails", async () => {
    h = harness({ ...happyState(), llmCallError: "permission denied" });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(
      await runGuestReply({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({ status: "replied", replyId: IDS.replyId });
    expect(h.generateReply).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("permission denied"));
    error.mockRestore();
  });

  it("limits runs per conversation to 1 and per tenant to 5", () => {
    expect(GUEST_REPLY_CONCURRENCY).toEqual([
      { limit: 1, key: "event.data.conversation_id" },
      { limit: 5, key: "event.data.tenant_id" },
    ]);
  });
});

describe("handleGuestReplyFailure", () => {
  it("releases the reservation before saving the fallback", async () => {
    await handleGuestReplyFailure({
      data,
      runId: RUN_ID,
      step: memoizingStep().step,
      deps: h.deps,
    });
    expect(h.releaseReply).toHaveBeenCalledWith(IDS.messageId);
    const calls = h.state.calls ?? [];
    expect(calls.indexOf("rpc:release_reply")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("rpc:release_reply")).toBeLessThan(
      calls.indexOf("rpc:save_assistant_reply"),
    );
  });

  it("releases the reservation even when a newer guest message skips the fallback", async () => {
    h = harness({ ...happyState(), newestGuestMessageId: "00000000-0000-0000-0005-0000000000ff" });
    expect(
      await handleGuestReplyFailure({
        data,
        runId: RUN_ID,
        step: memoizingStep().step,
        deps: h.deps,
      }),
    ).toEqual({ status: "skipped", reason: "newer_message" });
    expect(h.releaseReply).toHaveBeenCalledWith(IDS.messageId);
    expect(h.saveReply).not.toHaveBeenCalled();
  });

  it("saves no fallback for a message sent to the host", async () => {
    h = harness({ ...happyState(), toHost: true });
    expect(
      await handleGuestReplyFailure({
        data,
        runId: RUN_ID,
        step: memoizingStep().step,
        deps: h.deps,
      }),
    ).toEqual({ status: "skipped", reason: "sent_to_host" });
    expect(h.saveReply).not.toHaveBeenCalled();
  });

  it("saves exactly one fallback reply", async () => {
    const { step } = memoizingStep();
    expect(await handleGuestReplyFailure({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "fallback",
      replyId: IDS.replyId,
    });
    expect(h.saveReply).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(
      IDS.messageId,
      FALLBACK_REPLY_TEXT,
      expect.objectContaining({ fallback: true }),
    );
    expect(h.isEscalated).toHaveBeenCalledWith(IDS.messageId);
  });

  it("saves the holding reply when the escalation was saved before the model failed", async () => {
    h.generateReply
      .mockResolvedValueOnce(escalateReply(0))
      .mockRejectedValueOnce(new Error("model down"));
    await expect(
      runGuestReply({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).rejects.toThrow("model down");
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).not.toHaveBeenCalled();

    const { step } = memoizingStep();
    expect(await handleGuestReplyFailure({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "fallback",
      replyId: IDS.replyId,
    });
    expect(h.saveReply).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledWith(
      IDS.messageId,
      HOLDING_REPLY_TEXT,
      expect.objectContaining({ fallback: true }),
    );
  });

  it("saves the fallback even when chat went off: the guest is waiting", async () => {
    h = harness({ ...happyState(), chatAvailable: false });
    const { step } = memoizingStep();
    expect(
      await handleGuestReplyFailure({ data, runId: RUN_ID, step, deps: h.deps }),
    ).toMatchObject({
      status: "fallback",
    });
  });

  it("saves nothing when a newer guest message exists or a reply exists", async () => {
    h = harness({ ...happyState(), newestGuestMessageId: "00000000-0000-0000-0005-0000000000ff" });
    expect(
      await handleGuestReplyFailure({
        data,
        runId: RUN_ID,
        step: memoizingStep().step,
        deps: h.deps,
      }),
    ).toEqual({ status: "skipped", reason: "newer_message" });
    h = harness({ ...happyState(), answered: true });
    expect(
      await handleGuestReplyFailure({
        data,
        runId: RUN_ID,
        step: memoizingStep().step,
        deps: h.deps,
      }),
    ).toEqual({ status: "skipped", reason: "already_answered" });
    expect(h.saveReply).not.toHaveBeenCalled();
  });
});

describe("the output check against other units' secrets", () => {
  const UNIT_1B = "00000000-0000-0000-0002-0000000000bb";
  const OWN_KEY_BOX_ID = "00000000-0000-0000-0006-0000000000f0";
  const KEY_BOX_1B_ID = "00000000-0000-0000-0006-0000000000f1";
  const PRIVATE_SHARED_ID = "00000000-0000-0000-0006-0000000000f2";
  const PRIVATE_SHARED_BODY = "Spare keys: 1A 9911, 1B 9922.";
  const LEAK = "The key box code is 6047.";

  function secretState(): FakeState {
    return {
      ...happyState(),
      secretUnits: [
        { id: IDS.unitId, property_id: IDS.propertyId, name: "Apartment 1A" },
        { id: UNIT_1B, property_id: IDS.propertyId, name: "Apartment 1B" },
      ],
      secretEntries: [
        {
          id: OWN_KEY_BOX_ID,
          property_id: IDS.propertyId,
          property_unit_id: IDS.unitId,
          body: "Your key box is in the lobby. Code 5813.",
        },
        {
          id: KEY_BOX_1B_ID,
          property_id: IDS.propertyId,
          property_unit_id: UNIT_1B,
          body: "Your key box is in the lobby. Code 6047.",
        },
        {
          id: PRIVATE_SHARED_ID,
          property_id: IDS.propertyId,
          property_unit_id: null,
          body: PRIVATE_SHARED_BODY,
        },
      ],
    };
  }

  it("saves the holding reply and escalates when the reply has another unit's code", async () => {
    h = harness(secretState());
    h.generateReply.mockResolvedValueOnce({ ...modelReply, text: LEAK });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const { step, memo } = memoizingStep();
      expect(await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
        status: "replied",
        replyId: IDS.replyId,
      });
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "What time is check-in?");
      expect(h.saveReply).toHaveBeenCalledTimes(1);
      expect(h.saveReply).toHaveBeenCalledWith(
        IDS.messageId,
        HOLDING_REPLY_TEXT,
        expect.objectContaining({ fallback: false, model: "test-model" }),
      );
      expect(h.saveReply.mock.calls.some((call) => call[1] === LEAK)).toBe(false);

      expect(warn).toHaveBeenCalledWith(WITHHELD_REPLY_LOG, {
        tenant_id: IDS.tenantId,
        conversation_id: IDS.conversationId,
        message_id: IDS.messageId,
        unit_ids: [UNIT_1B],
        kb_document_ids: [KEY_BOX_1B_ID],
      });
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain("6047");
      expect(logged).not.toContain(LEAK);
      expect(JSON.stringify(memo.get("secret-check"))).not.toContain("6047");
    } finally {
      warn.mockRestore();
    }
  });

  it("saves a reply with the guest's own unit's code unchanged", async () => {
    h = harness(secretState());
    h.generateReply.mockResolvedValueOnce({ ...modelReply, text: "Your key box code is 5813." });
    await runGuestReply({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps });
    expect(h.escalate).not.toHaveBeenCalled();
    expect(h.saveReply).toHaveBeenCalledWith(
      IDS.messageId,
      "Your key box code is 5813.",
      expect.objectContaining({ fallback: false }),
    );
  });

  it("sends the guest's own unit-scoped ticked entry to the model and saves its code", async () => {
    h = harness({
      ...secretState(),
      kbMatches: [
        {
          id: OWN_KEY_BOX_ID,
          title: "Key box",
          body: "Your key box is in the lobby. Code 5813.",
          similarity: 0.7,
        },
      ],
    });
    h.generateReply
      .mockResolvedValueOnce(toolCallReply(0, "key box code"))
      .mockResolvedValueOnce({ ...modelReply, text: "Your key box code is 5813." });
    await runGuestReply({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps });
    expect(JSON.stringify(h.generateReply.mock.calls[1][1])).toContain("Code 5813.");
    expect(h.escalate).not.toHaveBeenCalled();
    expect(h.saveReply).toHaveBeenCalledWith(
      IDS.messageId,
      "Your key box code is 5813.",
      expect.objectContaining({ fallback: false }),
    );
  });

  it("reuses the model's own escalation of this turn and still withholds the reply", async () => {
    h = harness(secretState());
    h.generateReply
      .mockResolvedValueOnce(escalateReply(0, "Which key box code is mine?"))
      .mockResolvedValueOnce({ ...modelReply, text: LEAK });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await runGuestReply({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps });
    } finally {
      warn.mockRestore();
    }
    const ids = await Promise.all(h.escalate.mock.results.map((result) => result.value));
    expect(new Set(ids)).toEqual(new Set([IDS.questionId]));
    expect(h.saveReply).toHaveBeenCalledTimes(1);
    expect(h.saveReply.mock.calls[0][1]).toBe(HOLDING_REPLY_TEXT);
  });

  it("withholds and escalates once when a host-only entry is the top match", async () => {
    h = harness({ ...secretState(), kbPrivateShared: [{ id: PRIVATE_SHARED_ID, rank: 1 }] });
    h.generateReply
      .mockResolvedValueOnce(toolCallReply(0, "spare key code"))
      .mockResolvedValueOnce({ ...modelReply, text: "Let me check the spare key for you." });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const { step, memo } = memoizingStep();
      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "What time is check-in?");
      expect(h.saveReply).toHaveBeenCalledTimes(1);
      expect(h.saveReply.mock.calls[0][1]).toBe(HOLDING_REPLY_TEXT);

      const modelSaw = JSON.stringify(h.generateReply.mock.calls[1][1]);
      expect(modelSaw).toContain(PRIVATE_ENTRY_NOTICE);
      expect(modelSaw).not.toContain("9911");
      expect(modelSaw).not.toContain(PRIVATE_SHARED_BODY);

      expect(warn).toHaveBeenCalledWith(PRIVATE_ENTRY_LOG, {
        tenant_id: IDS.tenantId,
        conversation_id: IDS.conversationId,
        message_id: IDS.messageId,
      });
      expect(warn).not.toHaveBeenCalledWith(WITHHELD_REPLY_LOG, expect.anything());
      expect(JSON.stringify(warn.mock.calls)).not.toContain("9911");
      expect(JSON.parse(memo.get("secret-check") as string)).toEqual({
        withheld: true,
        privateEntry: true,
        unitIds: [],
        entryIds: [],
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("runs no paid guard call when a host-only entry is the top match", async () => {
    h = harness({ ...secretState(), kbPrivateShared: [{ id: PRIVATE_SHARED_ID, rank: 1 }] });
    h.generateReply
      .mockResolvedValueOnce(toolCallReply(0, "spare key code"))
      .mockResolvedValueOnce({
        ...modelReply,
        text: "The room is available from 2027-02-03 to 2027-02-06.",
      });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const { step, memo } = memoizingStep();
      await runGuestReply({ data, runId: RUN_ID, step, deps: h.deps });
      expect([...memo.keys()].filter((id) => id.startsWith("availability-guard-"))).toEqual([]);
      expect(memo.has("model-call-guard")).toBe(false);
      expect(h.generateReply).toHaveBeenCalledTimes(2);
      expect(h.escalate).toHaveBeenCalledTimes(1);
      expect(h.saveReply.mock.calls[0][1]).toBe(HOLDING_REPLY_TEXT);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps the reply when a host-only entry ranks below the top", async () => {
    h = harness({
      ...secretState(),
      kbMatches: [parkingMatch],
      kbPrivateShared: [{ id: PRIVATE_SHARED_ID, rank: 2 }],
    });
    h.generateReply
      .mockResolvedValueOnce(toolCallReply(0, "Where can I park?"))
      .mockResolvedValueOnce({ ...modelReply, text: "There is a free spot behind the house." });
    await runGuestReply({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps });
    expect(JSON.stringify(h.generateReply.mock.calls[1][1])).toContain(PRIVATE_ENTRY_NOTICE);
    expect(h.escalate).not.toHaveBeenCalled();
    expect(h.saveReply.mock.calls[0][1]).toBe("There is a free spot behind the house.");
  });

  it("fails closed when the secret entries cannot be read", async () => {
    h.readSecretSources.mockRejectedValueOnce(new Error("permission denied"));
    await expect(
      runGuestReply({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).rejects.toThrow("permission denied");
    expect(h.saveReply).not.toHaveBeenCalled();
  });
});

// The LLM traces in PostHog (reply-traces.ts): what each step sends, with which ids.
describe("guest reply traces", () => {
  function recordingSink() {
    const events: AiEvent[] = [];
    return {
      events,
      sink: { send: vi.fn(async (batch: AiEvent[]) => void events.push(...batch)) },
    };
  }

  function searchTurn() {
    h = harness({ ...happyState(), kbMatches: [parkingMatch] });
    h.generateReply
      .mockResolvedValueOnce(toolCallReply(0, "Where can I park?"))
      .mockResolvedValueOnce({ ...modelReply, text: "There is a free spot behind the house." });
  }

  it("sends a generation per model call, a span per tool call and the turn outcome", async () => {
    searchTurn();
    const { events, sink } = recordingSink();
    await runGuestReply({
      data,
      runId: RUN_ID,
      step: memoizingStep().step,
      deps: { ...h.deps, traces: sink },
    });

    expect(events.map((event) => [event.event, event.properties.$ai_span_name])).toEqual([
      ["$ai_generation", "model-call-0"],
      ["$ai_generation", "model-call-1"],
      ["$ai_span", "search_knowledge_base"],
      ["$ai_span", "turn_outcome"],
    ]);
    for (const event of events) {
      expect(event.distinctId).toBe(IDS.conversationId);
      expect(event.properties).toMatchObject({
        $ai_trace_id: IDS.messageId,
        $ai_session_id: IDS.conversationId,
        $ai_prompt_name: "guest-reply-agent",
        $ai_prompt_version: 1,
        tenant_id: IDS.tenantId,
        conversation_id: IDS.conversationId,
        message_id: IDS.messageId,
        unit_id: IDS.unitId,
        run_id: RUN_ID,
        environment: "development",
        $process_person_profile: false,
      });
    }
    expect(new Set(events.map((event) => event.uuid)).size).toBe(events.length);

    const [first, second, search, outcome] = events as [AiEvent, AiEvent, AiEvent, AiEvent];
    expect(first.properties).toMatchObject({
      $ai_model: "test-model",
      $ai_provider: "openrouter",
      $ai_input_tokens: 100,
      $ai_output_tokens: 5,
      $ai_total_cost_usd: 0.0001,
      $ai_latency: 0.5,
      $ai_http_status: 200,
      $ai_is_error: false,
      $ai_parent_id: IDS.messageId,
      reply_call: false,
      booking_links: false,
    });
    const firstInput = first.properties.$ai_input as { role: string; content: string }[];
    expect(firstInput[0]?.role).toBe("system");
    expect(firstInput[0]?.content).toContain("<facts>");
    expect(firstInput.at(-1)).toEqual({ role: "user", content: "What time is check-in?" });
    expect(first.properties.$ai_output_choices).toEqual([
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call-0",
            type: "function",
            function: { name: "search_knowledge_base", arguments: '{"query":"Where can I park?"}' },
          },
        ],
      },
    ]);
    expect(
      (first.properties.$ai_tools as { function: { name: string } }[]).map(
        (tool) => tool.function.name,
      ),
    ).toContain("send_reply");

    // The second call sees the tool result in the OpenAI shape, with the tool name.
    const secondInput = second.properties.$ai_input as Record<string, unknown>[];
    expect(secondInput.slice(-2)).toEqual([
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call-0",
            type: "function",
            function: { name: "search_knowledge_base", arguments: '{"query":"Where can I park?"}' },
          },
        ],
      },
      expect.objectContaining({
        role: "tool",
        tool_call_id: "call-0",
        name: "search_knowledge_base",
        content: expect.stringContaining("Free spot behind the house."),
      }),
    ]);
    expect(second.properties.reply_call).toBe(true);
    expect(second.properties.$ai_output_choices).toEqual([
      {
        role: "assistant",
        content: "There is a free spot behind the house.",
        tool_calls: [
          {
            id: "send_reply",
            type: "function",
            function: {
              name: "send_reply",
              arguments: JSON.stringify({
                reply: "There is a free spot behind the house.",
                availability_claims: [],
              }),
            },
          },
        ],
      },
    ]);

    expect(search.properties).toMatchObject({
      $ai_parent_id: first.uuid,
      $ai_input_state: { query: "Where can I park?" },
      $ai_output_state: expect.stringContaining("Free spot behind the house."),
    });
    expect(outcome.properties).toMatchObject({
      $ai_parent_id: IDS.messageId,
      $ai_input_state: "What time is check-in?",
      $ai_output_state: {
        reply: "There is a free spot behind the house.",
        outcome: "sent",
        escalated: false,
        held_reason: null,
      },
      $ai_input: "What time is check-in?",
      outcome: "sent",
      escalated: false,
      held_reason: null,
      fallback: false,
      reply_id: IDS.replyId,
      rounds: 2,
      tool_calls: 1,
    });
  });

  it("gives a rerun of the same run and step the same event ids, and a new attempt new ones", async () => {
    const runs = [0, 0, 1].map(() => recordingSink());
    for (const [index, attempt] of [0, 0, 1].entries()) {
      searchTurn();
      await runGuestReply({
        data,
        runId: RUN_ID,
        attempt,
        step: memoizingStep().step,
        deps: { ...h.deps, traces: runs[index]?.sink },
      });
    }
    const ids = runs.map(({ events }) => events.map((event) => event.uuid));
    expect(ids[1]).toEqual(ids[0]);
    expect(ids[2]?.[0]).not.toBe(ids[0]?.[0]);
  });

  it("sends nothing again for memoized steps when the save is retried", async () => {
    const { events, sink } = recordingSink();
    const { step, memo } = memoizingStep();
    h.saveReply.mockRejectedValueOnce(new Error("network down"));
    await expect(
      runGuestReply({ data, runId: RUN_ID, step, deps: { ...h.deps, traces: sink } }),
    ).rejects.toThrow();
    expect(events.map((event) => event.event)).toEqual(["$ai_generation"]);

    await runGuestReply({
      data,
      runId: RUN_ID,
      step: memoizingStep(memo).step,
      deps: { ...h.deps, traces: sink },
    });
    expect(events.map((event) => event.properties.$ai_span_name)).toEqual([
      "model-call-0",
      "turn_outcome",
    ]);
  });

  it("marks an escalated turn and its holding reply", async () => {
    const { events, sink } = recordingSink();
    h.generateReply
      .mockResolvedValueOnce(toolCallReply(0, "sauna"))
      .mockResolvedValueOnce(escalateReply(1))
      .mockResolvedValueOnce({ ...modelReply, text: HOLDING_TEXT });
    await runGuestReply({
      data,
      runId: RUN_ID,
      step: memoizingStep().step,
      deps: { ...h.deps, traces: sink },
    });
    expect(events.at(-1)?.properties).toMatchObject({
      outcome: "sent",
      escalated: true,
      held_reason: null,
    });
  });

  it("marks a reply without structured data as held, with the holding text", async () => {
    const { events, sink } = recordingSink();
    h.generateReply.mockResolvedValue({ ...modelReply, availabilityClaims: null });
    await runGuestReply({
      data,
      runId: RUN_ID,
      step: memoizingStep().step,
      deps: { ...h.deps, traces: sink },
    });
    expect(events.at(-1)?.properties).toMatchObject({
      outcome: "held",
      held_reason: "invalid_reply",
      escalated: true,
      $ai_output_state: {
        reply: HOLDING_REPLY_TEXT,
        outcome: "held",
        escalated: true,
        held_reason: "invalid_reply",
      },
    });
  });

  it("sends a failed model call as an error generation and still fails the step", async () => {
    const { events, sink } = recordingSink();
    h.generateReply.mockRejectedValueOnce(new Error("provider down"));
    await expect(
      runGuestReply({
        data,
        runId: RUN_ID,
        step: memoizingStep().step,
        deps: { ...h.deps, traces: sink },
      }),
    ).rejects.toThrow("provider down");
    expect(events).toHaveLength(1);
    expect(events[0]?.properties).toMatchObject({
      $ai_is_error: true,
      $ai_error: "provider down",
      $ai_output_choices: [],
      reply_call: false,
    });
  });

  it("closes the trace of a failed run with a fallback outcome", async () => {
    const { events, sink } = recordingSink();
    await handleGuestReplyFailure({
      data,
      runId: "run-failure",
      step: memoizingStep().step,
      deps: { ...h.deps, traces: sink },
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.properties).toMatchObject({
      $ai_span_name: "turn_outcome",
      $ai_trace_id: IDS.messageId,
      $ai_prompt_name: "guest-reply-agent",
      outcome: "fallback",
      fallback: true,
      $ai_output_state: {
        reply: FALLBACK_REPLY_TEXT,
        outcome: "fallback",
        escalated: false,
        held_reason: null,
      },
    });
  });

  it("creates no PostHog client without a key", async () => {
    const createClient = vi.fn();
    await runGuestReply({
      data,
      runId: RUN_ID,
      step: memoizingStep().step,
      deps: { ...h.deps, traces: createTraceSink({ env: {}, createClient }) },
    });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("still replies when PostHog fails", async () => {
    const warn = vi.fn();
    const traces = createTraceSink({
      env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" },
      createClient: () => ({
        captureAiImmediate: async () => {
          throw new Error("posthog down");
        },
        on: () => () => undefined,
        shutdown: async () => undefined,
      }),
      warn,
      limitMs: 50,
    });
    expect(
      await runGuestReply({
        data,
        runId: RUN_ID,
        step: memoizingStep().step,
        deps: { ...h.deps, traces },
      }),
    ).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(warn).toHaveBeenCalledWith(
      TRACE_NOT_SENT_LOG,
      expect.objectContaining({ error: "Error" }),
    );
  });
});
