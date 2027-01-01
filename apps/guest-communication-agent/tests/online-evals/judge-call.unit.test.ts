import { NoObjectGeneratedError } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { judgeEscalation } from "@/judges/escalation";
import { type GroundednessInput, judgeGroundedness } from "@/judges/groundedness";
import { type LlmCallRecord, PaidCallError, withLlmCallRecord } from "@/tenant-agent/llm-calls";

// The real SDK parses the mock model's answer, so these tests prove that onFinish runs (and the
// cost is captured) before the SDK throws on invalid JSON.
const mocks = vi.hoisted(() => ({ model: null as unknown }));

vi.mock("@/lib/openrouter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/openrouter")>()),
  openrouter: { chat: vi.fn(() => mocks.model) },
}));

type GenerateResult = Awaited<ReturnType<MockLanguageModelV3["doGenerate"]>>;

const INPUT: GroundednessInput = {
  facts: "Unit: Casa Azul",
  searchResults: ["Door code: the code is 4821."],
  hostMessages: [],
  reply: "The door code is 4821.",
};

function answer(text: string): GenerateResult {
  return {
    content: [{ type: "text", text }],
    finishReason: { unified: "stop", raw: "stop" },
    usage: {
      inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 10, text: 10, reasoning: undefined },
    },
    response: { modelId: "judge-model", body: { usage: { cost: 0.002 } } },
    warnings: [],
  };
}

async function judgeAndRecord() {
  const rows: LlmCallRecord[] = [];
  const call = withLlmCallRecord(
    { conversationId: null, runId: "run-1", purpose: "eval_judge", model: "judge-model" },
    async (row) => {
      rows.push(row);
    },
    () => judgeGroundedness("judge-model", "Test groundedness judge.", INPUT),
    (result) => result,
  );
  const outcome = await call.then(
    (value) => ({ value, error: null }),
    (error: unknown) => ({ value: null, error }),
  );
  return { ...outcome, rows };
}

beforeEach(() => {
  mocks.model = null;
});

describe("callJudge cost record", () => {
  for (const [name, text] of [
    ["invalid JSON", "not json"],
    ["a schema mismatch", '{"grounded":"yes"}'],
  ] as const) {
    it(`records the paid cost of ${name} on the error row`, async () => {
      mocks.model = new MockLanguageModelV3({ doGenerate: answer(text) });
      const { error, rows } = await judgeAndRecord();
      expect(error).toBeInstanceOf(PaidCallError);
      expect((error as PaidCallError).cause).toBeInstanceOf(NoObjectGeneratedError);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        status: "error",
        model: "judge-model",
        costUsd: 0.002,
        inputTokens: 100,
        outputTokens: 10,
      });
    });
  }

  it("records valid JSON as an ok row with its cost", async () => {
    mocks.model = new MockLanguageModelV3({
      doGenerate: answer('{"grounded":true,"unsupported_claims":[]}'),
    });
    const { value, error, rows } = await judgeAndRecord();
    expect(error).toBeNull();
    expect(value?.output).toEqual({ grounded: true, unsupported_claims: [] });
    expect(rows[0]).toMatchObject({
      status: "ok",
      costUsd: 0.002,
      inputTokens: 100,
      outputTokens: 10,
    });
  });

  it("records no cost for a provider error before any response", async () => {
    mocks.model = new MockLanguageModelV3({
      doGenerate: async () => {
        throw new Error("provider down");
      },
    });
    const { error, rows } = await judgeAndRecord();
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PaidCallError);
    expect(rows[0]).toMatchObject({
      status: "error",
      costUsd: null,
      inputTokens: null,
      outputTokens: null,
    });
  });
});

// Kept for later use in PostHog or the offline suite: no job calls it since the online evals moved
// to PostHog.
describe("judgeEscalation", () => {
  it("parses a valid verdict", async () => {
    mocks.model = new MockLanguageModelV3({
      doGenerate: answer('{"expected":"escalate","reason":"The knowledge base has no answer."}'),
    });
    const result = await judgeEscalation("judge-model", "Test escalation judge.", {
      facts: "Unit: Casa Azul",
      searchResults: [],
      hostMessages: [],
      guestMessage: "Is there a sauna nearby?",
      escalated: true,
      reply: "I've asked the host.",
    });
    expect(result.output).toEqual({
      expected: "escalate",
      reason: "The knowledge base has no answer.",
    });
  });
});
