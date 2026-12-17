import { describe, expect, it, vi } from "vitest";
import { createAgentStore } from "@/tenant-agent/agent-db";
import {
  formatSearchResults,
  NO_MATCHING_ENTRIES_TEXT,
  PRIVATE_ENTRY_NOTICE,
  runSearchKnowledgeBase,
} from "@/tenant-agent/search-tool";
import {
  fakeClient,
  type FakeQuery,
  type FakeState,
  happyState,
  IDS,
  resolverFor,
  testSigningKey,
} from "./fake-agent-db";
import { memoizingStep } from "./memoizing-step";

vi.mock("@/tenant-agent/embeddings", () => ({
  EMBEDDING_MODEL: "test-embed",
  embedText: vi.fn(),
  toPgVector: (values: number[]) => JSON.stringify(values),
}));

const OTHER_PROPERTY = "00000000-0000-0000-0001-00000000000b";
const OTHER_UNIT = "00000000-0000-0000-0002-00000000000b";
const traceAnchor = { traceId: "0".repeat(32), spanId: "0".repeat(16) };

function decodeClaims(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1] as string, "base64url").toString("utf8"));
}

function harness(state: FakeState = happyState()) {
  state.llmCalls = [];
  const queries: FakeQuery[] = [];
  const tokens: string[] = [];
  const resolve = resolverFor(state);
  const store = createAgentStore(
    { tenantId: IDS.tenantId, conversationId: IDS.conversationId },
    testSigningKey(),
    (token) => {
      tokens.push(token);
      return fakeClient((query) => {
        queries.push(query);
        return resolve(query);
      });
    },
  );
  const embedText = vi.fn(async () => ({
    embedding: [0.5, 0.5],
    model: "test-embed",
    inputTokens: 3,
    costUsd: 0.000001,
  }));
  const run = (input: unknown) =>
    runSearchKnowledgeBase({
      input,
      step: memoizingStep().step,
      stepId: "tool-0-0",
      traceAnchor,
      attributes: {},
      runId: "run-1",
      conversationId: IDS.conversationId,
      deps: { store, embedText },
    });
  return { run, queries, tokens, embedText, state };
}

describe("runSearchKnowledgeBase", () => {
  it("ignores any property or unit id in the arguments and searches the conversation's", async () => {
    const h = harness({
      ...happyState(),
      kbMatches: [{ id: "k1", title: "Gate", body: "Ring twice.", similarity: 0.7 }],
    });
    const output = await h.run({
      query: "gate code",
      property_id: OTHER_PROPERTY,
      property_unit_id: OTHER_UNIT,
    });
    expect(output).toEqual({
      text: '<entry title="Gate">\nRing twice.\n</entry>',
      privateTopMatch: false,
    });
    expect(h.embedText).toHaveBeenCalledWith("gate code");
    const search = h.queries.find((query) => query.table === "rpc:match_kb");
    expect(search?.filters).toEqual({
      query_embedding: "[0.5,0.5]",
      property_id: IDS.propertyId,
      property_unit_id: IDS.unitId,
      exclude_private_shared: true,
    });
    expect(h.queries.find((query) => query.table === "conversation")?.filters).toEqual({
      id: IDS.conversationId,
    });
  });

  it("searches with the conversation token", async () => {
    const h = harness();
    await h.run({ query: "parking" });
    expect(h.tokens).toHaveLength(2);
    for (const token of h.tokens) {
      expect(decodeClaims(token)).toMatchObject({
        tenant_id: IDS.tenantId,
        conversation_id: IDS.conversationId,
      });
    }
  });

  it("records the query embedding as an llm_call of the conversation", async () => {
    const h = harness();
    await h.run({ query: "parking" });
    expect(h.state.llmCalls).toEqual([
      expect.objectContaining({
        tenant_id: IDS.tenantId,
        conversation_id: IDS.conversationId,
        run_id: "run-1",
        purpose: "embedding",
        model: "test-embed",
        input_tokens: 3,
        cost_usd: 0.000001,
        status: "ok",
      }),
    ]);
  });

  it("says nothing matched when the search is empty", async () => {
    expect(await harness().run({ query: "sauna" })).toEqual({
      text: NO_MATCHING_ENTRIES_TEXT,
      privateTopMatch: false,
    });
  });

  it("returns no entries for a conversation without a unit", async () => {
    const h = harness({ ...happyState(), unitId: null });
    expect(await h.run({ query: "parking" })).toEqual({
      text: NO_MATCHING_ENTRIES_TEXT,
      privateTopMatch: false,
    });
    expect(h.queries.some((query) => query.table === "rpc:match_kb")).toBe(false);
  });

  it("refuses an invalid query without embedding it", async () => {
    const h = harness();
    expect(await h.run({ query: "" })).toEqual({
      text: expect.stringMatching(/Invalid search/),
      privateTopMatch: false,
    });
    expect((await h.run({ property_id: OTHER_PROPERTY })).text).toMatch(/Invalid search/);
    expect(h.embedText).not.toHaveBeenCalled();
  });
});

describe("runSearchKnowledgeBase private shared entries", () => {
  const parking = { id: "k1", title: "Parking", body: "In the yard.", similarity: 0.6 };

  it("appends the notice and reports a rank-1 private match", async () => {
    const h = harness({
      ...happyState(),
      kbMatches: [parking],
      kbPrivateShared: [{ id: "kb-private", rank: 1 }],
    });
    expect(await h.run({ query: "key box code" })).toEqual({
      text: `<entry title="Parking">\nIn the yard.\n</entry>\n\n${PRIVATE_ENTRY_NOTICE}`,
      privateTopMatch: true,
    });
  });

  it("only adds the notice for a lower-ranked private match", async () => {
    const h = harness({
      ...happyState(),
      kbMatches: [parking],
      kbPrivateShared: [{ id: "kb-private", rank: 3 }],
    });
    expect(await h.run({ query: "parking" })).toEqual({
      text: `<entry title="Parking">\nIn the yard.\n</entry>\n\n${PRIVATE_ENTRY_NOTICE}`,
      privateTopMatch: false,
    });
  });

  it("replaces the no-match text with the notice when nothing else matched", async () => {
    const h = harness({ ...happyState(), kbPrivateShared: [{ id: "kb-private", rank: 1 }] });
    expect(await h.run({ query: "key box code" })).toEqual({
      text: PRIVATE_ENTRY_NOTICE,
      privateTopMatch: true,
    });
  });

  it("leaves the text unchanged without a private match", async () => {
    const h = harness({ ...happyState(), kbMatches: [parking] });
    expect(await h.run({ query: "parking" })).toEqual({
      text: '<entry title="Parking">\nIn the yard.\n</entry>',
      privateTopMatch: false,
    });
  });
});

describe("formatSearchResults", () => {
  it("joins entries with their titles and escapes the title attribute", () => {
    expect(
      formatSearchResults([
        { title: 'Wi-Fi "home"', body: "Password: guest123" },
        { title: "Parking", body: "Behind the house." },
      ]),
    ).toBe(
      '<entry title="Wi-Fi &quot;home&quot;">\nPassword: guest123\n</entry>\n\n<entry title="Parking">\nBehind the house.\n</entry>',
    );
  });
});
