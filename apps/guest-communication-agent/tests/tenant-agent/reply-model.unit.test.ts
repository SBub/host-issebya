import { generateText, type ModelMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaidCallError } from "@/tenant-agent/llm-calls";
import { createGenerateReply, generateReply, REPLY_MODEL } from "@/tenant-agent/reply-model";

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: vi.fn(),
}));
vi.mock("@/agent/run-model", () => ({ MODEL: "test/reply-model" }));
vi.mock("@/lib/openrouter", () => ({
  openrouter: { chat: vi.fn((model: string) => ({ model, client: "plain" })) },
  openrouterToolChoice: { chat: vi.fn((model: string) => ({ model, client: "tool-choice" })) },
  openRouterCostUsd: vi.fn(() => 0.0042),
}));

const generateTextMock = vi.mocked(generateText);

function modelResult(text: string, toolCalls: unknown[] = [], finishReason = "stop") {
  return {
    text,
    toolCalls,
    finishReason,
    usage: { inputTokens: 120, outputTokens: 3 },
    response: { body: { usage: { cost: 0.0042 } } },
  } as unknown as Awaited<ReturnType<typeof generateText>>;
}

function sendReply(input: unknown) {
  return { toolCallId: "reply-1", toolName: "send_reply", input };
}

describe("generateReply", () => {
  beforeEach(() => {
    generateTextMock.mockReset();
  });

  it("throws a PaidCallError carrying the usage of an empty reply", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    generateTextMock.mockResolvedValue(modelResult("  "));

    const error = await generateReply("system", [], { toolChoice: "any" }).catch(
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

  it.each(["any", "reply"] as const)(
    "calls the tool-choice client for tool choice %s (issue #228)",
    async (toolChoice) => {
      generateTextMock.mockResolvedValue(modelResult("Check-in is at 15:00."));
      await generateReply("system", [], { toolChoice });
      expect(generateTextMock).toHaveBeenCalledWith(
        expect.objectContaining({ model: { model: REPLY_MODEL, client: "tool-choice" } }),
      );
    },
  );

  it("calls the model without SDK retries", async () => {
    generateTextMock.mockResolvedValue(modelResult("Check-in is at 15:00."));
    await generateReply("system", [], { toolChoice: "reply" });
    expect(generateTextMock).toHaveBeenCalledWith(
      expect.objectContaining({
        maxRetries: 0,
        maxOutputTokens: 2000,
        toolChoice: { type: "tool", toolName: "send_reply" },
      }),
    );
  });

  it("allows the server-built system message in messages (issue #232)", async () => {
    generateTextMock.mockResolvedValue(modelResult("Check-in is at 15:00."));
    const messages: ModelMessage[] = [
      { role: "user", content: "Is 1 to 3 May free?" },
      {
        role: "system",
        content: "In availability_claims, list these stays: 2027-05-01 to 2027-05-03.",
      },
    ];
    await generateReply("system", messages, { toolChoice: "reply" });
    expect(generateTextMock).toHaveBeenCalledWith(
      expect.objectContaining({ allowSystemInMessages: true, messages }),
    );
  });

  it("marks a reply cut by the output limit as truncated, without throwing when it is empty", async () => {
    generateTextMock.mockResolvedValue(modelResult("", [], "length"));
    const empty = await generateReply("system", [], { toolChoice: "reply" });
    expect(empty).toMatchObject({
      text: "",
      toolCalls: [],
      availabilityClaims: null,
      truncated: true,
    });

    generateTextMock.mockResolvedValue(
      modelResult("", [sendReply({ reply: "Check-in is at 15:00." })], "length"),
    );
    expect((await generateReply("system", [], { toolChoice: "reply" })).truncated).toBe(true);
  });

  it("marks a completed reply as not truncated", async () => {
    generateTextMock.mockResolvedValue(modelResult("Check-in is at 15:00."));
    expect((await generateReply("system", [], { toolChoice: "any" })).truncated).toBe(false);
  });

  it("returns the text and the mapped usage", async () => {
    generateTextMock.mockResolvedValue(modelResult(" Check-in is at 15:00. "));
    const reply = await generateReply("system", [], { toolChoice: "any" });
    expect(reply).toMatchObject({
      text: "Check-in is at 15:00.",
      toolCalls: [],
      availabilityClaims: null,
      model: REPLY_MODEL,
      inputTokens: 120,
      outputTokens: 3,
      costUsd: 0.0042,
    });
  });

  it("calls and reports the model it was created for", async () => {
    generateTextMock.mockResolvedValue(modelResult("Check-in is at 15:00."));
    const reply = await createGenerateReply("some/model")("system", [], { toolChoice: "any" });
    expect(generateTextMock).toHaveBeenCalledWith(
      expect.objectContaining({ model: { model: "some/model", client: "tool-choice" } }),
    );
    expect(reply.model).toBe("some/model");
  });

  it("requires a tool call in the tool rounds and registers send_reply", async () => {
    generateTextMock.mockResolvedValue(modelResult("Check-in is at 15:00."));
    await generateReply("system", [], { toolChoice: "any" });
    const args = generateTextMock.mock.calls[0]?.[0] as { toolChoice: unknown; tools: object };
    expect(args.toolChoice).toBe("required");
    expect(Object.keys(args.tools)).toContain("send_reply");
  });

  it("returns the reply and the claims of a send_reply call", async () => {
    generateTextMock.mockResolvedValue(
      modelResult("", [
        sendReply({
          reply: " Yes, 3 to 6 February 2027 is available. ",
          availability_claims: [
            { checkIn: "2027-02-03", checkOut: "2027-02-06", claim: "available" },
          ],
        }),
      ]),
    );
    const reply = await generateReply("system", [], { toolChoice: "reply" });
    expect(reply).toMatchObject({
      text: "Yes, 3 to 6 February 2027 is available.",
      toolCalls: [],
      availabilityClaims: [{ checkIn: "2027-02-03", checkOut: "2027-02-06", claim: "available" }],
    });
  });

  it("reports the claim count of a send_reply call with 11 claims (issue #233)", async () => {
    const claims = Array.from({ length: 11 }, (_, index) => ({
      checkIn: `2027-03-${String(index + 1).padStart(2, "0")}`,
      checkOut: `2027-03-${String(index + 2).padStart(2, "0")}`,
      claim: "not_available",
    }));
    generateTextMock.mockResolvedValue(
      modelResult("", [sendReply({ reply: "Taken.", availability_claims: claims })]),
    );
    const reply = await generateReply("system", [], { toolChoice: "reply" });
    expect(reply).toMatchObject({ text: "Taken.", availabilityClaims: null, tooManyClaims: 11 });
  });

  it("sets no claim count on a valid send_reply call", async () => {
    generateTextMock.mockResolvedValue(modelResult("", [sendReply({ reply: "Hello" })]));
    const reply = await generateReply("system", [], { toolChoice: "reply" });
    expect(reply.availabilityClaims).toEqual([]);
    expect(reply).not.toHaveProperty("tooManyClaims");
  });

  it("maps an invalid send_reply call to null claims without throwing", async () => {
    generateTextMock.mockResolvedValue(
      modelResult("", [{ ...sendReply({ reply: "Hello" }), invalid: true }]),
    );
    const reply = await generateReply("system", [], { toolChoice: "reply" });
    expect(reply).toMatchObject({ text: "Hello", toolCalls: [], availabilityClaims: null });
  });

  it("maps a send_reply input that fails the schema to null claims", async () => {
    generateTextMock.mockResolvedValue(
      modelResult("", [
        sendReply({
          reply: "It is free.",
          availability_claims: [{ checkIn: "3 Feb", checkOut: "2027-02-06", claim: "free" }],
        }),
      ]),
    );
    const reply = await generateReply("system", [], { toolChoice: "reply" });
    expect(reply).toMatchObject({ text: "It is free.", toolCalls: [], availabilityClaims: null });
  });

  it("returns plain text without a tool call with null claims", async () => {
    generateTextMock.mockResolvedValue(modelResult("Yes, it is available."));
    const reply = await generateReply("system", [], { toolChoice: "reply" });
    expect(reply).toMatchObject({
      text: "Yes, it is available.",
      toolCalls: [],
      availabilityClaims: null,
    });
  });

  it("drops a send_reply call that comes with a data tool call", async () => {
    const check = {
      toolCallId: "call-1",
      toolName: "check_availability",
      input: { checkIn: "2027-02-03", checkOut: "2027-02-06" },
    };
    generateTextMock.mockResolvedValue(
      modelResult("", [
        check,
        sendReply({ reply: "Yes, it is available.", availability_claims: [] }),
      ]),
    );
    const reply = await generateReply("system", [], { toolChoice: "any" });
    expect(reply.toolCalls).toEqual([check]);
    expect(reply.availabilityClaims).toBeNull();
  });
});
