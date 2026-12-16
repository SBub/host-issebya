import { beforeEach, describe, expect, it, vi } from "vitest";
import { type EmbedKbEntryDeps, runEmbedKbEntry } from "@/tenant-agent/embed-kb-entry";
import { createKbStore } from "@/tenant-agent/kb-db";
import { fakeClient, type FakeQuery, type FakeResult, IDS, testSigningKey } from "./fake-agent-db";
import { memoizingStep } from "./memoizing-step";

vi.mock("@/lib/supabase.js", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/tenant-agent/embeddings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tenant-agent/embeddings")>()),
  embedText: vi.fn(),
}));

const KB_ID = "00000000-0000-0000-0006-00000000000a";
const data = { kb_document_id: KB_ID };
const VECTOR = [0.25, 0.5, 0.75];
const RUN_ID = "run-embed-1";

function embedded(embedding: number[]) {
  return { embedding, model: "test-embed", inputTokens: 7, costUsd: 0.000002 };
}

interface Row {
  title: string;
  body: string;
  content_hash: string;
  embedded_hash: string | null;
  embedding: string | null;
}

// A kb_document row with the database's compare-and-set: the update lands only while the hash it
// filters on is still current.
function rowResolver(state: State) {
  return (query: FakeQuery): FakeResult => {
    if (query.table === "llm_call") {
      if (state.llmCallError) {
        return { data: null, error: { message: state.llmCallError } };
      }
      state.llmCalls.push(query.patch ?? {});
      return { data: null, error: null };
    }
    const row = state.row;
    if (query.patch) {
      if (!row || query.filters.content_hash !== row.content_hash) {
        return { data: [], error: null };
      }
      Object.assign(row, query.patch);
      return { data: [{ id: KB_ID }], error: null };
    }
    return { data: row ? { ...row } : null, error: null };
  };
}

function edit(row: Row, body: string): void {
  row.body = body;
  row.content_hash = `hash-of-${body}`;
}

interface State {
  row: Row | null;
  llmCalls: Record<string, unknown>[];
  llmCallError?: string;
}

interface Harness {
  deps: EmbedKbEntryDeps;
  state: State;
  embedText: ReturnType<typeof vi.fn>;
  lookupTenant: ReturnType<typeof vi.fn>;
  saveEmbedding: ReturnType<typeof vi.fn>;
  tokens: string[];
}

function harness(): Harness {
  const state: State = {
    llmCalls: [],
    row: {
      title: "Parking",
      body: "Behind the house.",
      content_hash: "h1",
      embedded_hash: null,
      embedding: null,
    },
  };
  const tokens: string[] = [];
  const key = testSigningKey();
  const embedText = vi.fn(async () => embedded(VECTOR));
  const lookupTenant = vi.fn(async () => IDS.tenantId);
  const saveEmbedding = vi.fn();
  const deps: EmbedKbEntryDeps = {
    lookupTenant,
    embedText,
    makeStore: (tenantId) => {
      const real = createKbStore(tenantId, key, (token) => {
        tokens.push(token);
        return fakeClient(rowResolver(state));
      });
      saveEmbedding.mockImplementation(real.saveEmbedding);
      return { read: real.read, saveEmbedding, recordLlmCall: real.recordLlmCall };
    },
  };
  return { deps, state, embedText, lookupTenant, saveEmbedding, tokens };
}

let h: Harness;
beforeEach(() => {
  h = harness();
});

describe("runEmbedKbEntry", () => {
  it("embeds title and body and saves with the hash it read", async () => {
    const { step, memo } = memoizingStep();
    expect(await runEmbedKbEntry({ data, runId: RUN_ID, step, deps: h.deps })).toEqual({
      status: "embedded",
    });
    expect(h.embedText).toHaveBeenCalledWith("Parking\n\nBehind the house.");
    expect(h.saveEmbedding).toHaveBeenCalledWith(KB_ID, "h1", VECTOR);
    expect(h.state.row).toMatchObject({ embedded_hash: "h1", embedding: JSON.stringify(VECTOR) });
    expect([...memo.keys()]).toEqual(["start-trace", "lookup-tenant", "embed", "save"]);
  });

  it("never overwrites an edit made during embedding, and the next event embeds it", async () => {
    h.embedText.mockImplementationOnce(async () => {
      edit(h.state.row as Row, "Free spot by the gate.");
      return embedded(VECTOR);
    });
    expect(
      await runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({
      status: "stale",
    });
    expect(h.state.row?.embedded_hash).toBeNull();
    expect(h.state.row?.embedded_hash).not.toBe(h.state.row?.content_hash);

    // The edit's own event (a new id for the new hash) is a new run.
    expect(
      await runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({
      status: "embedded",
    });
    expect(h.embedText).toHaveBeenLastCalledWith("Parking\n\nFree spot by the gate.");
    expect(h.state.row?.embedded_hash).toBe("hash-of-Free spot by the gate.");
  });

  it("skips a deleted entry without a model call", async () => {
    h.lookupTenant.mockResolvedValueOnce(null);
    expect(
      await runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({
      status: "skipped",
      reason: "not_found",
    });
    h.state.row = null;
    expect(
      await runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({
      status: "skipped",
      reason: "not_found",
    });
    expect(h.embedText).not.toHaveBeenCalled();
  });

  it("skips an entry that is already up to date without a model call", async () => {
    (h.state.row as Row).embedded_hash = "h1";
    expect(
      await runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({
      status: "skipped",
      reason: "up_to_date",
    });
    expect(h.embedText).not.toHaveBeenCalled();
  });

  it("a duplicate kb/changed event makes no model call", async () => {
    expect(
      await runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({
      status: "embedded",
    });
    expect(
      await runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({
      status: "skipped",
      reason: "up_to_date",
    });
    expect(h.embedText).toHaveBeenCalledTimes(1);
  });

  it("reuses the embed step when the save is retried", async () => {
    const { step, memo } = memoizingStep();
    h.saveEmbedding.mockRejectedValueOnce(new Error("network down"));
    await expect(runEmbedKbEntry({ data, runId: RUN_ID, step, deps: h.deps })).rejects.toThrow(
      "network down",
    );

    const retry = memoizingStep(memo);
    expect(await runEmbedKbEntry({ data, runId: RUN_ID, step: retry.step, deps: h.deps })).toEqual({
      status: "embedded",
    });
    expect(h.embedText).toHaveBeenCalledTimes(1);
  });

  it("records one embedding llm_call without a conversation, with the tenant token", async () => {
    await runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps });
    expect(h.state.llmCalls).toEqual([
      expect.objectContaining({
        tenant_id: IDS.tenantId,
        conversation_id: null,
        run_id: RUN_ID,
        purpose: "embedding",
        model: "test-embed",
        input_tokens: 7,
        output_tokens: null,
        cost_usd: 0.000002,
        status: "ok",
        error: null,
      }),
    ]);
  });

  it("records a failed embedding call as an error and rethrows", async () => {
    h.embedText.mockRejectedValueOnce(new Error("provider down"));
    await expect(
      runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).rejects.toThrow("provider down");
    expect(h.state.llmCalls).toEqual([
      expect.objectContaining({
        purpose: "embedding",
        status: "error",
        error: "provider down",
        cost_usd: null,
        input_tokens: null,
      }),
    ]);
  });

  it("records nothing when no embedding call is made", async () => {
    (h.state.row as Row).embedded_hash = "h1";
    await runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps });
    expect(h.state.llmCalls).toEqual([]);
  });

  it("still saves the embedding when recording the llm_call fails", async () => {
    h.state.llmCallError = "permission denied";
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(
      await runEmbedKbEntry({ data, runId: RUN_ID, step: memoizingStep().step, deps: h.deps }),
    ).toEqual({ status: "embedded" });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("permission denied"));
    error.mockRestore();
  });

  it("never stores the token or the entry text in a step result", async () => {
    const { step, memo } = memoizingStep();
    await runEmbedKbEntry({ data, runId: RUN_ID, step, deps: h.deps });
    const stored = [...memo.values()].join("\n");
    expect(h.tokens.length).toBeGreaterThanOrEqual(2);
    for (const token of h.tokens) {
      expect(stored).not.toContain(token.split(".")[2]);
    }
    expect(stored).not.toContain("Parking");
    expect(stored).not.toContain("Behind the house.");
  });
});
