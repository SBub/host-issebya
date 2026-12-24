import type { SupabaseClient } from "@supabase/supabase-js";
import { createAgentClient, failOn } from "@/tenant-agent/agent-db";
import { type AgentSigningKey, mintTenantToken } from "@/tenant-agent/agent-token";
import { toPgVector } from "@/tenant-agent/embeddings";
import { insertLlmCall, type LlmCallRecord } from "@/tenant-agent/llm-calls";

// The embedding job's database access, as the tenant token of one tenant (no conversation): RLS
// limits it to that tenant, and the kb_document write guard to the embedding columns. Each method
// mints its own token inside the call, like agent-db.ts.

interface KbEntryText {
  title: string;
  body: string;
  contentHash: string;
  embeddedHash: string | null;
}

export interface KbStore {
  read(kbDocumentId: string): Promise<KbEntryText | null>;
  // Compare-and-set on content_hash: 0 when the text changed since it was read, else 1.
  saveEmbedding(kbDocumentId: string, contentHash: string, embedding: number[]): Promise<number>;
  // The tenant token: only rows without a conversation pass the llm_call insert policy.
  recordLlmCall(record: LlmCallRecord): Promise<void>;
}

export function createKbStore(
  tenantId: string,
  key: AgentSigningKey,
  makeClient: (token: string) => SupabaseClient = createAgentClient,
): KbStore {
  const client = () => makeClient(mintTenantToken(tenantId, key));

  async function read(kbDocumentId: string): Promise<KbEntryText | null> {
    const { data, error } = await client()
      .from("kb_document")
      .select("title, body, content_hash, embedded_hash")
      .eq("id", kbDocumentId)
      .maybeSingle();
    failOn(error, "reading the knowledge base entry");
    if (!data) {
      return null;
    }
    const row = data as {
      title: string;
      body: string;
      content_hash: string;
      embedded_hash: string | null;
    };
    return {
      title: row.title,
      body: row.body,
      contentHash: row.content_hash,
      embeddedHash: row.embedded_hash,
    };
  }

  async function saveEmbedding(
    kbDocumentId: string,
    contentHash: string,
    embedding: number[],
  ): Promise<number> {
    const { data, error } = await client()
      .from("kb_document")
      .update({ embedding: toPgVector(embedding), embedded_hash: contentHash })
      .eq("id", kbDocumentId)
      .eq("content_hash", contentHash)
      .select("id");
    failOn(error, "saving the embedding");
    return (data ?? []).length;
  }

  async function recordLlmCall(record: LlmCallRecord): Promise<void> {
    return insertLlmCall(client(), tenantId, { ...record, conversationId: null });
  }

  return { read, saveEmbedding, recordLlmCall };
}
