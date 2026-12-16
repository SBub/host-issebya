import { embed } from "ai";
import { openRouterCostUsd, openrouter } from "@/lib/openrouter";

// Knowledge base embeddings (issue #40). kb_document.embedding and match_kb's query_embedding are
// vector(1536): the model and the dimension change together with a migration.
export const EMBEDDING_MODEL = "openai/text-embedding-3-small";
const EMBEDDING_DIMENSIONS = 1536;

export function kbEmbeddingInput(title: string, body: string): string {
  return `${title}\n\n${body}`;
}

export interface EmbeddingResult {
  embedding: number[];
  model: string;
  inputTokens: number | null;
  costUsd: number | null;
}

// A wrong length throws so the Inngest step retries instead of saving garbage.
export async function embedText(value: string): Promise<EmbeddingResult> {
  const { embedding, usage, response } = await embed({
    model: openrouter.embedding(EMBEDDING_MODEL),
    value,
    // No SDK retries: one llm_call row per paid attempt (see generateReply in reply-model.ts).
    maxRetries: 0,
  });
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `[tenant-agent] embedding has ${embedding.length} dimensions, expected ${EMBEDDING_DIMENSIONS}`,
    );
  }
  return {
    embedding,
    model: EMBEDDING_MODEL,
    inputTokens: Number.isFinite(usage?.tokens) ? usage.tokens : null,
    costUsd: openRouterCostUsd(response?.body),
  };
}

// PostgREST accepts a pgvector in its "[1,2,3]" text form.
export function toPgVector(values: number[]): string {
  return JSON.stringify(values);
}
