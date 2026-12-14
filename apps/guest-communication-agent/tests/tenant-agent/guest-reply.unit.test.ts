import type { GetStepTools } from "inngest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { inngest } from "@/lib/inngest";
import { type AgentStore, createAgentStore, type ReplyTurn } from "@/tenant-agent/agent-db";
import {
  type GuestReplyDeps,
  handleGuestReplyFailure,
  runGuestReply,
} from "@/tenant-agent/guest-reply";
import { FALLBACK_REPLY_TEXT } from "@/tenant-agent/prompt";
import type { GeneratedReply } from "@/tenant-agent/reply-model";
import {
  fakeClient,
  type FakeState,
  happyState,
  IDS,
  resolverFor,
  testSigningKey,
} from "./fake-agent-db";

// The real model client pulls in OpenRouter; every test injects its own generateReply.
vi.mock("@/tenant-agent/reply-model", () => ({ generateReply: vi.fn() }));

// Like Inngest: a step that finished once returns its stored (JSON) result on every later
// execution of the same run instead of running again; a step that threw stores nothing.
function memoizingStep(memo = new Map<string, string>()) {
  const run = vi.fn(async (id: string, fn: () => Promise<unknown>) => {
    if (memo.has(id)) {
      return JSON.parse(memo.get(id) as string);
    }
    const result = await fn();
    memo.set(id, JSON.stringify(result ?? null));
    return result;
  });
  return { step: { run } as unknown as GetStepTools<typeof inngest>, memo, run };
}

const data = {
  tenant_id: IDS.tenantId,
  conversation_id: IDS.conversationId,
  message_id: IDS.messageId,
};

const modelReply: GeneratedReply = {
  text: "Check-in is from 15:00.",
  model: "test-model",
  inputTokens: 120,
  outputTokens: 12,
  startedAt: "2026-12-14T12:00:00.000Z",
  finishedAt: "2026-12-14T12:00:02.000Z",
};

const now = () => new Date(Date.UTC(2026, 11, 14, 12, 0, 0));

interface Harness {
  deps: GuestReplyDeps;
  generateReply: ReturnType<typeof vi.fn>;
  saveReply: ReturnType<typeof vi.fn>;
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
  const store: AgentStore = { check: real.check, load: real.load, saveReply };
  const generateReply = vi.fn(async () => modelReply);
  return { deps: { store, generateReply, now }, generateReply, saveReply, tokens, state };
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
    const [system, messages] = h.generateReply.mock.calls[0];
    expect(system).toContain("Check-in time: 15:00");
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
    expect([...memo.keys()]).toEqual(["start-trace", "check", "load", "model-call", "save-reply"]);
  });

  it("never stores an agent token in a step result", async () => {
    const { step, memo } = memoizingStep();
    await runGuestReply({ data, step, deps: h.deps });
    expect(h.tokens.length).toBeGreaterThanOrEqual(3);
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
