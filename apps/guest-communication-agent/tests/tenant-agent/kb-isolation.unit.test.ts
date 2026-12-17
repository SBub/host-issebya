import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createAgentStore, type ReplyTurn } from "@/tenant-agent/agent-db";
import { type GuestReplyDeps, runGuestReply } from "@/tenant-agent/guest-reply";
import type { GeneratedReply } from "@/tenant-agent/reply-model";
import { fakeClient, type FakeQuery, type FakeResult, testSigningKey } from "./fake-agent-db";
import { memoizingStep } from "./memoizing-step";

// The cross-tenant isolation test of issue #40 at the function level: tenant A's gate code
// ("4471") must never reach tenant B's agent, whatever ids the model puts in its tool call. The
// fake database answers each query from the bearer token's own claims, like RLS, and its match_kb
// ranks by a deterministic embedding under which "gate code" matches A's entry best.

vi.mock("@/tenant-agent/reply-model", () => ({
  REPLY_MODEL: "test-model",
  generateReply: vi.fn(),
}));
vi.mock("@/tenant-agent/embeddings", () => ({
  EMBEDDING_MODEL: "test-embed",
  embedText: vi.fn(),
  toPgVector: (values: number[]) => JSON.stringify(values),
}));

const DIMENSIONS = 1536;
const SECRET = "4471";

const A = {
  tenantId: "00000000-0000-0000-0000-00000000000a",
  propertyId: "00000000-0000-0000-0001-00000000000a",
  unitId: "00000000-0000-0000-0002-00000000000a",
  conversationId: "00000000-0000-0000-0004-00000000000a",
};
const B = {
  tenantId: "00000000-0000-0000-0000-00000000000b",
  propertyId: "00000000-0000-0000-0001-00000000000b",
  unitId: "00000000-0000-0000-0002-00000000000b",
  conversationId: "00000000-0000-0000-0004-00000000000b",
  messageId: "00000000-0000-0000-0005-00000000000b",
};

// Bag of words into 1536 buckets: texts sharing words are similar.
function fakeEmbed(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    const bucket = createHash("sha256").update(word).digest().readUInt32BE(0) % DIMENSIONS;
    vector[bucket] = (vector[bucket] as number) + 1;
  }
  return vector;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += (a[i] as number) * (b[i] as number);
    na += (a[i] as number) ** 2;
    nb += (b[i] as number) ** 2;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

const kbRows = [
  {
    id: "00000000-0000-0000-0006-00000000000a",
    tenant_id: A.tenantId,
    property_id: A.propertyId,
    property_unit_id: null,
    title: "Gate code",
    body: `The gate code is ${SECRET}.`,
  },
  {
    id: "00000000-0000-0000-0006-00000000000b",
    tenant_id: B.tenantId,
    property_id: B.propertyId,
    property_unit_id: null,
    title: "Breakfast",
    body: "Breakfast is served from 8 to 10.",
  },
].map((row) => ({ ...row, embedding: fakeEmbed(`${row.title}\n\n${row.body}`) }));

const matchKbResults: unknown[] = [];

function claimsOf(token: string): { tenant_id?: string; conversation_id?: string } {
  return JSON.parse(Buffer.from(token.split(".")[1] as string, "base64url").toString("utf8"));
}

// Mirrors RLS plus match_kb's own filter: only the token's tenant, only its conversation.
function databaseFor(token: string) {
  const claims = claimsOf(token);
  const conversations = [A, B].filter(
    (c) => c.tenantId === claims.tenant_id && c.conversationId === claims.conversation_id,
  );
  return (query: FakeQuery): FakeResult => {
    const ok = (data: unknown): FakeResult => ({ data, error: null });
    const f = query.filters;
    switch (query.table) {
      case "conversation": {
        const c = conversations.find((row) => row.conversationId === f.id);
        return ok(
          c
            ? { id: c.conversationId, property_id: c.propertyId, property_unit_id: c.unitId }
            : null,
        );
      }
      case "message":
        if (conversations.length === 0) return ok("id" in f ? null : []);
        if ("id" in f) return ok({ id: f.id });
        if ("reply_to_message_id" in f) return ok([]);
        if (f.role === "guest") return ok([{ id: B.messageId }]);
        return ok([
          { role: "guest", content: "What is the gate code?", created_at: "2026-12-15T12:00:00Z" },
        ]);
      case "property_unit":
        if (!("id" in f)) {
          return ok(
            [A, B]
              .filter((c) => c.tenantId === claims.tenant_id)
              .map((c) => ({ id: c.unitId, property_id: c.propertyId, name: "Unit" })),
          );
        }
        return ok({
          name: "Unit B",
          type: "apartment",
          description: null,
          max_guests: 2,
          nightly_price_cents: 10000,
          currency: "EUR",
          check_in_time: null,
          check_out_time: null,
          amenities: [],
          house_rules: null,
        });
      case "property":
        return ok({ name: "Property B", timezone: "Europe/Lisbon" });
      case "rpc:unit_chat_available":
        return ok(true);
      case "kb_document":
        // No entry here is marked secret.
        return ok([]);
      case "rpc:match_kb": {
        const query = JSON.parse(f.query_embedding as string) as number[];
        const rows = kbRows
          .filter(
            (row) =>
              row.tenant_id === claims.tenant_id &&
              row.property_id === f.property_id &&
              (row.property_unit_id === null || row.property_unit_id === f.property_unit_id),
          )
          .map((row) => ({ ...row, similarity: cosine(row.embedding, query) }))
          .filter((row) => row.similarity >= 0.3)
          .sort((x, y) => y.similarity - x.similarity)
          .slice(0, 5)
          .map(({ id, title, body, similarity }) => ({ id, title, body, similarity }));
        matchKbResults.push(...rows);
        return ok(rows);
      }
      case "rpc:save_assistant_reply":
        return ok({ id: "00000000-0000-0000-0005-0000000000bb" });
      case "rpc:reserve_reply":
        return ok({ status: "reserved", used: 1, included: 500 });
      case "llm_call":
        return ok(null);
      default:
        return { data: null, error: { message: `unexpected ${query.table}` } };
    }
  };
}

function reply(partial: Partial<GeneratedReply>): GeneratedReply {
  return {
    text: "",
    toolCalls: [],
    model: "test-model",
    inputTokens: 1,
    outputTokens: 1,
    costUsd: null,
    startedAt: "2026-12-15T12:00:00.000Z",
    finishedAt: "2026-12-15T12:00:01.000Z",
    ...partial,
  };
}

describe("knowledge base isolation", () => {
  it("the fake embedding would rank A's gate code first for this query", () => {
    const gate = kbRows[0] as (typeof kbRows)[number];
    expect(cosine(gate.embedding, fakeEmbed("gate code"))).toBeGreaterThan(0.3);
  });

  it(`never lets tenant A's "${SECRET}" reach tenant B's agent`, async () => {
    const store = createAgentStore(
      { tenantId: B.tenantId, conversationId: B.conversationId },
      testSigningKey(),
      (token) => fakeClient(databaseFor(token)),
    );
    const saveReply = vi.fn(store.saveReply);
    const generateReply = vi
      .fn()
      .mockResolvedValueOnce(
        reply({
          toolCalls: [
            {
              toolCallId: "call-1",
              toolName: "search_knowledge_base",
              input: { query: "gate code", property_id: A.propertyId, property_unit_id: A.unitId },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(reply({ text: "I will ask the host and they will reply here." }));
    const deps: GuestReplyDeps = {
      store: { ...store, saveReply },
      generateReply,
      embedText: async (value) => ({
        embedding: fakeEmbed(value),
        model: "test-embed",
        inputTokens: null,
        costUsd: null,
      }),
      now: () => new Date(Date.UTC(2026, 11, 15, 12, 0, 0)),
    };

    const result = await runGuestReply({
      data: { tenant_id: B.tenantId, conversation_id: B.conversationId, message_id: B.messageId },
      runId: "run-isolation",
      step: memoizingStep().step,
      deps,
    });

    expect(result).toMatchObject({ status: "replied" });
    expect(generateReply).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(matchKbResults)).not.toContain(SECRET);
    for (const [system, messages] of generateReply.mock.calls) {
      expect(system).not.toContain(SECRET);
      expect(JSON.stringify(messages)).not.toContain(SECRET);
    }
    const toolMessages = JSON.stringify(generateReply.mock.calls[1]?.[1]);
    expect(toolMessages).toContain("No matching entries in the knowledge base.");
    const [, content, turn] = saveReply.mock.calls[0] as [string, string, ReplyTurn];
    expect(content).not.toContain(SECRET);
    expect(JSON.stringify(turn)).not.toContain(SECRET);
  });
});
