import { beforeEach, describe, expect, it, vi } from "vitest";
import { type AgentStore, createAgentStore, type ReplyTurn } from "@/tenant-agent/agent-db";
import {
  type GuestReplyDeps,
  handleGuestReplyFailure,
  MAX_TOOL_ROUNDS,
  runGuestReply,
} from "@/tenant-agent/guest-reply";
import { ALREADY_ESCALATED_TEXT, ESCALATED_TEXT } from "@/tenant-agent/escalate-tool";
import { FALLBACK_REPLY_TEXT, HOLDING_REPLY_TEXT } from "@/tenant-agent/prompt";
import type { GeneratedReply } from "@/tenant-agent/reply-model";
import {
  fakeClient,
  type FakeState,
  happyState,
  IDS,
  resolverFor,
  testSigningKey,
} from "./fake-agent-db";
import { memoizingStep } from "./memoizing-step";

// The real model and embedding clients pull in OpenRouter; every test injects its own.
vi.mock("@/tenant-agent/reply-model", () => ({ generateReply: vi.fn() }));
vi.mock("@/tenant-agent/embeddings", () => ({
  embedText: vi.fn(),
  toPgVector: (values: number[]) => JSON.stringify(values),
}));

const data = {
  tenant_id: IDS.tenantId,
  conversation_id: IDS.conversationId,
  message_id: IDS.messageId,
};

const modelReply: GeneratedReply = {
  text: "Check-in is from 15:00.",
  toolCalls: [],
  model: "test-model",
  inputTokens: 120,
  outputTokens: 12,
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
    model: "test-model",
    inputTokens: 100,
    outputTokens: 5,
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
  escalate: ReturnType<typeof vi.fn>;
  isEscalated: ReturnType<typeof vi.fn>;
  tokens: string[];
  state: FakeState;
}

// The real createAgentStore over a fake database, so the tokens it mints can be checked.
function harness(state: FakeState = happyState()): Harness {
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
  const escalate = vi.fn((messageId: string, question: string) =>
    real.escalate(messageId, question),
  );
  const isEscalated = vi.fn((messageId: string) => real.isEscalated(messageId));
  const store: AgentStore = {
    check: real.check,
    load: real.load,
    saveReply,
    searchKnowledgeBase,
    escalate,
    isEscalated,
  };
  const generateReply = vi.fn(async (): Promise<GeneratedReply> => modelReply);
  const embedText = vi.fn(async () => [0.1, 0.2, 0.3]);
  return {
    deps: { store, generateReply, embedText, now },
    generateReply,
    embedText,
    saveReply,
    searchKnowledgeBase,
    escalate,
    isEscalated,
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
    expect(await runGuestReply({ data, step, deps: h.deps })).toEqual({
      status: "skipped",
      reason: "chat_off",
    });
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.saveReply).not.toHaveBeenCalled();
  });

  it("skips without a model call when a newer guest message exists", async () => {
    h = harness({ ...happyState(), newestGuestMessageId: "00000000-0000-0000-0005-0000000000ff" });
    const { step } = memoizingStep();
    expect(await runGuestReply({ data, step, deps: h.deps })).toEqual({
      status: "skipped",
      reason: "newer_message",
    });
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.saveReply).not.toHaveBeenCalled();
  });

  it("saves one reply to the event's message with the model text and turn", async () => {
    const { step } = memoizingStep();
    expect(await runGuestReply({ data, step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.generateReply).toHaveBeenCalledTimes(1);
    const [system, messages, options] = h.generateReply.mock.calls[0];
    expect(system).toContain("Check-in time: 15:00");
    expect(options).toEqual({ toolChoice: "auto" });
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
    await expect(runGuestReply({ data, step, deps: h.deps })).rejects.toThrow("network down");

    const retry = memoizingStep(memo);
    expect(await runGuestReply({ data, step: retry.step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.generateReply).toHaveBeenCalledTimes(1);
    expect(h.saveReply).toHaveBeenCalledTimes(2);
    expect([...memo.keys()]).toEqual([
      "start-trace",
      "check",
      "load",
      "model-call-0",
      "save-reply",
    ]);
  });

  it("searches the knowledge base on a factual question and answers from the result", async () => {
    h = harness({ ...happyState(), kbMatches: [parkingMatch] });
    h.generateReply
      .mockResolvedValueOnce(toolCallReply(0, "Where can I park?"))
      .mockResolvedValueOnce({ ...modelReply, text: "There is a free spot behind the house." });
    const { step, memo } = memoizingStep();

    expect(await runGuestReply({ data, step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.embedText).toHaveBeenCalledTimes(1);
    expect(h.embedText).toHaveBeenCalledWith("Where can I park?");
    expect(h.generateReply).toHaveBeenCalledTimes(2);
    const secondMessages = h.generateReply.mock.calls[1][1];
    expect(JSON.stringify(secondMessages)).toContain("Free spot behind the house.");
    expect([...memo.keys()]).toEqual([
      "start-trace",
      "check",
      "load",
      "model-call-0",
      "tool-0-0",
      "model-call-1",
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

  it("stops after 3 tool rounds and forces a text reply", async () => {
    h.generateReply.mockImplementation(async (_system, _messages, options) =>
      options.toolChoice === "none" ? modelReply : toolCallReply(0),
    );
    const { step, memo } = memoizingStep();

    expect(await runGuestReply({ data, step, deps: h.deps })).toMatchObject({
      status: "replied",
    });
    expect(h.generateReply).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS + 1);
    expect(h.generateReply.mock.calls.map((call) => call[2])).toEqual([
      { toolChoice: "auto" },
      { toolChoice: "auto" },
      { toolChoice: "auto" },
      { toolChoice: "none" },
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
    await runGuestReply({ data, step, deps: h.deps });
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
    await expect(runGuestReply({ data, step, deps: h.deps })).rejects.toThrow("network down");

    const retry = memoizingStep(memo);
    expect(await runGuestReply({ data, step: retry.step, deps: h.deps })).toMatchObject({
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

    expect(await runGuestReply({ data, step, deps: h.deps })).toEqual({
      status: "replied",
      replyId: IDS.replyId,
    });
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "Is there a sauna nearby?");
    expect([...memo.keys()]).toEqual([
      "start-trace",
      "check",
      "load",
      "model-call-0",
      "tool-0-0",
      "model-call-1",
      "tool-1-0",
      "model-call-2",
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

    await runGuestReply({ data, step, deps: h.deps });
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "Sauna?");
    expect([...memo.keys()].filter((id) => id.startsWith("tool-"))).toEqual(["tool-0-0"]);
    const secondMessages = JSON.stringify(h.generateReply.mock.calls[1][1]);
    expect(secondMessages).toContain(ESCALATED_TEXT);
    expect(secondMessages).toContain(ALREADY_ESCALATED_TEXT);
    expect(JSON.stringify(h.generateReply.mock.calls[2][1])).toContain(ALREADY_ESCALATED_TEXT);
  });

  it("does not escalate again when the save is retried", async () => {
    h.generateReply
      .mockResolvedValueOnce(escalateReply(0))
      .mockResolvedValueOnce({ ...modelReply, text: HOLDING_TEXT });
    h.saveReply.mockRejectedValueOnce(new Error("network down"));
    const { step, memo } = memoizingStep();
    await expect(runGuestReply({ data, step, deps: h.deps })).rejects.toThrow("network down");

    const retry = memoizingStep(memo);
    expect(await runGuestReply({ data, step: retry.step, deps: h.deps })).toMatchObject({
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
    await runGuestReply({ data, step, deps: h.deps });
    expect(h.tokens.length).toBeGreaterThanOrEqual(4);
    const stored = [...memo.values()].join("\n");
    for (const token of h.tokens) {
      expect(stored).not.toContain(token);
      expect(stored).not.toContain(token.split(".")[2]);
    }
  });
});

describe("handleGuestReplyFailure", () => {
  it("saves exactly one fallback reply", async () => {
    const { step } = memoizingStep();
    expect(await handleGuestReplyFailure({ data, step, deps: h.deps })).toEqual({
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
    await expect(runGuestReply({ data, step: memoizingStep().step, deps: h.deps })).rejects.toThrow(
      "model down",
    );
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.saveReply).not.toHaveBeenCalled();

    const { step } = memoizingStep();
    expect(await handleGuestReplyFailure({ data, step, deps: h.deps })).toEqual({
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
    expect(await handleGuestReplyFailure({ data, step, deps: h.deps })).toMatchObject({
      status: "fallback",
    });
  });

  it("saves nothing when a newer guest message exists or a reply exists", async () => {
    h = harness({ ...happyState(), newestGuestMessageId: "00000000-0000-0000-0005-0000000000ff" });
    expect(
      await handleGuestReplyFailure({ data, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({ status: "skipped", reason: "newer_message" });
    h = harness({ ...happyState(), answered: true });
    expect(
      await handleGuestReplyFailure({ data, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({ status: "skipped", reason: "already_answered" });
    expect(h.saveReply).not.toHaveBeenCalled();
  });
});
