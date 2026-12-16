import { generateText } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaidCallError } from "@/tenant-agent/llm-calls";
import { createGenerateReply, generateReply, REPLY_MODEL } from "@/tenant-agent/reply-model";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: vi.fn(),
}));
vi.mock("@/agent/run-model", () => ({ MODEL: "test/reply-model" }));
vi.mock("@/lib/openrouter", () => ({
  openrouter: { chat: vi.fn((model: string) => ({ model })) },
  openRouterCostUsd: vi.fn(() => 0.0042),
}));

const generateTextMock = vi.mocked(generateText);

function modelResult(text: string, toolCalls: unknown[] = []) {
  return {
    text,
    toolCalls,
    finishReason: "stop",
    usage: { inputTokens: 120, outputTokens: 3 },
    response: { body: { usage: { cost: 0.0042 } } },
  } as unknown as Awaited<ReturnType<typeof generateText>>;
}

describe("generateReply", () => {
  beforeEach(() => {
    generateTextMock.mockReset();
  });

  it("throws a PaidCallError carrying the usage of an empty reply", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    generateTextMock.mockResolvedValue(modelResult("  "));

    const error = await generateReply("system", [], { toolChoice: "auto" }).catch(
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(PaidCallError);
    expect((error as PaidCallError).message).toBe("empty reply");
    expect((error as PaidCallError).usage).toEqual({
      model: REPLY_MODEL,
      inputTokens: 120,
      outputTokens: 3,
      costUsd: 0.0042,
    });
    expect(warn).toHaveBeenCalledWith("[tenant-agent] empty model reply (finishReason stop)");
    warn.mockRestore();
  });

  it("calls the model without SDK retries", async () => {
    generateTextMock.mockResolvedValue(modelResult("Check-in is at 15:00."));
    await generateReply("system", [], { toolChoice: "none" });
    expect(generateTextMock).toHaveBeenCalledWith(
      expect.objectContaining({ maxRetries: 0, toolChoice: "none" }),
    );
  });

  it("returns the text and the mapped usage", async () => {
    generateTextMock.mockResolvedValue(modelResult(" Check-in is at 15:00. "));
    const reply = await generateReply("system", [], { toolChoice: "auto" });
    expect(reply).toMatchObject({
      text: "Check-in is at 15:00.",
      toolCalls: [],
      model: REPLY_MODEL,
      inputTokens: 120,
      outputTokens: 3,
      costUsd: 0.0042,
    });
  });

  it("calls and reports the model it was created for", async () => {
    generateTextMock.mockResolvedValue(modelResult("Check-in is at 15:00."));
    const reply = await createGenerateReply("some/model")("system", [], { toolChoice: "auto" });
    expect(generateTextMock).toHaveBeenCalledWith(
      expect.objectContaining({ model: { model: "some/model" } }),
    );
    expect(reply.model).toBe("some/model");
  });
});
