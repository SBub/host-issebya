import { describe, expect, it } from "vitest";
import { createKbStore } from "@/tenant-agent/kb-db";
import { type FakeQuery, type FakeResult, fakeClient, IDS, testSigningKey } from "./fake-agent-db";

const KB_ID = "00000000-0000-0000-0006-00000000000a";

function decodeClaims(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split(".")[1] as string, "base64url").toString("utf8"));
}

function harness(resolve: (query: FakeQuery) => FakeResult) {
  const tokens: string[] = [];
  const queries: FakeQuery[] = [];
  const store = createKbStore(IDS.tenantId, testSigningKey(), (token) => {
    tokens.push(token);
    return fakeClient((query) => {
      queries.push(query);
      return resolve(query);
    });
  });
  return { store, tokens, queries };
}

describe("createKbStore", () => {
  it("reads with a fresh tenant token that has no conversation_id", async () => {
    const h = harness(() => ({
      data: { title: "Parking", body: "Behind.", content_hash: "h1", embedded_hash: null },
      error: null,
    }));
    expect(await h.store.read(KB_ID)).toEqual({
      title: "Parking",
      body: "Behind.",
      contentHash: "h1",
      embeddedHash: null,
    });
    await h.store.read(KB_ID);
    expect(h.tokens).toHaveLength(2);
    expect(h.tokens[0]).not.toBe(h.tokens[1]);
    const claims = decodeClaims(h.tokens[0] as string);
    expect(claims.tenant_id).toBe(IDS.tenantId);
    expect(claims).not.toHaveProperty("conversation_id");
    expect(h.queries[0]).toMatchObject({ table: "kb_document", filters: { id: KB_ID } });
  });

  it("returns null for a missing entry", async () => {
    const h = harness(() => ({ data: null, error: null }));
    expect(await h.store.read(KB_ID)).toBeNull();
  });

  it("saves the embedding with compare-and-set on id and content_hash", async () => {
    const h = harness(() => ({ data: [{ id: KB_ID }], error: null }));
    expect(await h.store.saveEmbedding(KB_ID, "h1", [0.5, 0.25])).toBe(1);
    expect(h.queries[0]).toEqual({
      table: "kb_document",
      filters: { id: KB_ID, content_hash: "h1" },
      patch: { embedding: "[0.5,0.25]", embedded_hash: "h1" },
    });
  });

  it("returns 0 when the text changed since it was read", async () => {
    const h = harness(() => ({ data: [], error: null }));
    expect(await h.store.saveEmbedding(KB_ID, "old", [1])).toBe(0);
  });

  it("throws on a database error", async () => {
    const h = harness(() => ({ data: null, error: { message: "boom" } }));
    await expect(h.store.saveEmbedding(KB_ID, "h1", [1])).rejects.toThrow(/saving the embedding/);
  });

  it("records an llm_call with the tenant token and never a conversation", async () => {
    const h = harness(() => ({ data: null, error: null }));
    await h.store.recordLlmCall({
      conversationId: "00000000-0000-0000-0004-00000000000a",
      runId: "run-1",
      purpose: "embedding",
      model: "test-embed",
      inputTokens: 5,
      outputTokens: null,
      costUsd: null,
      status: "ok",
      error: null,
      startedAt: "2026-12-16T10:00:00.000Z",
      finishedAt: "2026-12-16T10:00:00.000Z",
    });
    expect(h.queries[0]).toMatchObject({
      table: "llm_call",
      patch: { tenant_id: IDS.tenantId, conversation_id: null, purpose: "embedding" },
    });
    expect(decodeClaims(h.tokens[0] as string).conversation_id).toBeUndefined();
  });
});
