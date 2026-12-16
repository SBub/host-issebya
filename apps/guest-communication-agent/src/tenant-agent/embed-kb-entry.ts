import type { GetStepTools } from "inngest";
import { inngest } from "@/lib/inngest";
import { createAdminClient } from "@/lib/supabase";
import { startTraceRoot, steppedSpan } from "@/lib/tracing";
import { readAgentSigningKey } from "@/tenant-agent/agent-token";
import {
  EMBEDDING_MODEL,
  type EmbeddingResult,
  embedText,
  kbEmbeddingInput,
} from "@/tenant-agent/embeddings";
import {
  KB_CHANGED_EVENT,
  type KbChangedData,
  kbChangedDataSchema,
} from "@/tenant-agent/kb-events";
import { createKbStore, type KbStore } from "@/tenant-agent/kb-db";
import { withLlmCallRecord } from "@/tenant-agent/llm-calls";

// Keeps one knowledge base entry's embedding in step with its text (issue #40, D2). The text is
// read and the embedding saved with the tenant token; the save is compare-and-set on
// content_hash, so an edit made while the model ran is never overwritten with an old embedding
// (that edit's own event, or the hourly sweeper, embeds it). Step results hold the hash and the
// vector, never the entry text and never the token.

type StepTools = GetStepTools<typeof inngest>;

export interface EmbedKbEntryDeps {
  lookupTenant: (kbDocumentId: string) => Promise<string | null>;
  makeStore: (tenantId: string) => KbStore;
  embedText: (value: string) => Promise<EmbeddingResult>;
}

export type EmbedKbEntryResult =
  | { status: "embedded" }
  | { status: "stale" }
  | { status: "skipped"; reason: "not_found" | "up_to_date" | "invalid" };

type EmbedOutcome =
  | { done: false; hash: string; embedding: number[] }
  | { done: true; reason: "not_found" | "up_to_date" };

export interface EmbedKbEntryParams {
  data: KbChangedData;
  runId: string;
  step: StepTools;
  deps: EmbedKbEntryDeps;
}

export async function runEmbedKbEntry({
  data,
  runId,
  step,
  deps,
}: EmbedKbEntryParams): Promise<EmbedKbEntryResult> {
  const kbAttributes = { "gca.kb_document_id": data.kb_document_id };

  const traceAnchor = await step.run("start-trace", async () => {
    const { anchor } = await startTraceRoot(
      "tenant_agent.embed_kb_entry",
      kbAttributes,
      async () => {},
    );
    return anchor;
  });

  async function lookupTenant(): Promise<string | null> {
    return deps.lookupTenant(data.kb_document_id);
  }
  const tenantId = await steppedSpan(
    step,
    "lookup-tenant",
    traceAnchor,
    "tenant_agent.kb_lookup_tenant",
    kbAttributes,
    lookupTenant,
  );
  if (!tenantId) {
    return { status: "skipped", reason: "not_found" };
  }

  const attributes = { ...kbAttributes, "gca.tenant_id": tenantId };
  const store = deps.makeStore(tenantId);

  async function embedEntry(): Promise<EmbedOutcome> {
    const entry = await store.read(data.kb_document_id);
    if (!entry) {
      return { done: true, reason: "not_found" };
    }
    if (entry.embeddedHash === entry.contentHash) {
      return { done: true, reason: "up_to_date" };
    }
    const input = kbEmbeddingInput(entry.title, entry.body);
    const { embedding } = await withLlmCallRecord(
      { conversationId: null, runId, purpose: "embedding", model: EMBEDDING_MODEL },
      store.recordLlmCall,
      () => deps.embedText(input),
      (result) => ({
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: null,
        costUsd: result.costUsd,
      }),
    );
    return { done: false, hash: entry.contentHash, embedding };
  }
  const embedded = await steppedSpan(
    step,
    "embed",
    traceAnchor,
    "tenant_agent.kb_embed",
    attributes,
    embedEntry,
  );
  if (embedded.done) {
    return { status: "skipped", reason: embedded.reason };
  }

  async function saveEmbedding(): Promise<number> {
    if (embedded.done) {
      return 0;
    }
    return store.saveEmbedding(data.kb_document_id, embedded.hash, embedded.embedding);
  }
  const saved = await steppedSpan(
    step,
    "save",
    traceAnchor,
    "tenant_agent.kb_save_embedding",
    attributes,
    saveEmbedding,
  );

  return saved > 0 ? { status: "embedded" } : { status: "stale" };
}

// Second service role use in src/tenant-agent/ (see sweeper.ts): reads tenant_id only, through a
// function executable by service_role alone; the entry text is read with the tenant token.
async function lookupKbTenant(kbDocumentId: string): Promise<string | null> {
  const { data, error } = await createAdminClient().rpc("kb_document_tenant", {
    kb_document_id: kbDocumentId,
  });
  if (error) {
    throw new Error(`[tenant-agent] kb_document_tenant failed: ${error.message}`);
  }
  return (data as string | null) ?? null;
}

function buildDeps(): EmbedKbEntryDeps {
  const key = readAgentSigningKey();
  return {
    lookupTenant: lookupKbTenant,
    makeStore: (tenantId) => createKbStore(tenantId, key),
    embedText,
  };
}

export const embedKbEntryFunction = inngest.createFunction(
  {
    id: "embed-kb-entry",
    triggers: [{ event: KB_CHANGED_EVENT }],
    // One run per entry at a time: two quick saves never race two embeddings.
    concurrency: { limit: 1, key: "event.data.kb_document_id" },
    retries: 3,
  },
  async ({ event, step, runId }) => {
    const parsed = kbChangedDataSchema.safeParse(event.data);
    if (!parsed.success) {
      return { status: "skipped", reason: "invalid" } satisfies EmbedKbEntryResult;
    }
    return runEmbedKbEntry({ data: parsed.data, runId, step, deps: buildDeps() });
  },
);
