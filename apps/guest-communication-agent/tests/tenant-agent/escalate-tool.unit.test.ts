import { describe, expect, it, vi } from "vitest";
import type { AgentStore } from "@/tenant-agent/agent-db";
import {
  ESCALATED_TEXT,
  INVALID_QUESTION_TEXT,
  runEscalateToHost,
} from "@/tenant-agent/escalate-tool";
import { IDS } from "./fake-agent-db";
import { memoizingStep } from "./memoizing-step";

const traceAnchor = { traceId: "0".repeat(32), spanId: "0".repeat(16) };

function harness() {
  const escalate = vi.fn(async () => IDS.questionId);
  const store = { escalate } as unknown as AgentStore;
  const memo = memoizingStep();
  const run = (input: unknown, messageId = IDS.messageId) =>
    runEscalateToHost({
      input,
      messageId,
      step: memo.step,
      stepId: "tool-1-0",
      traceAnchor,
      attributes: {},
      deps: { store },
    });
  return { run, escalate, memo };
}

describe("runEscalateToHost", () => {
  it("records the question for the run's guest message and returns the escalated text", async () => {
    const h = harness();
    expect(await h.run({ question: "  Is there a sauna nearby?  " })).toBe(ESCALATED_TEXT);
    expect(h.escalate).toHaveBeenCalledTimes(1);
    expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "Is there a sauna nearby?");
  });

  it("ignores any message id the model sends", async () => {
    const h = harness();
    await h.run({ question: "Sauna?", message_id: "00000000-0000-0000-0005-00000000000b" });
    expect(h.escalate).toHaveBeenCalledWith(IDS.messageId, "Sauna?");
  });

  it("refuses an invalid question without a store call", async () => {
    const h = harness();
    expect(await h.run({ question: "" })).toBe(INVALID_QUESTION_TEXT);
    expect(await h.run({ question: "x".repeat(1001) })).toBe(INVALID_QUESTION_TEXT);
    expect(await h.run({})).toBe(INVALID_QUESTION_TEXT);
    expect(h.escalate).not.toHaveBeenCalled();
  });

  it("runs in its own step and is not repeated when the step is replayed", async () => {
    const h = harness();
    await h.run({ question: "Sauna?" });
    expect(h.memo.run).toHaveBeenCalledWith("tool-1-0", expect.any(Function));
    expect([...h.memo.memo.keys()]).toEqual(["tool-1-0"]);
    expect(await h.run({ question: "Sauna?" })).toBe(ESCALATED_TEXT);
    expect(h.escalate).toHaveBeenCalledTimes(1);
  });
});
