import { embed } from "ai";
import { openrouter } from "@/lib/openrouter";

// Knowledge base embeddings (issue #40). kb_document.embedding and match_kb's query_embedding are
// vector(1536): the model and the dimension change together with a migration.
const EMBEDDING_MODEL = "openai/text-embedding-3-small";
const EMBEDDING_DIMENSIONS = 1536;

export function kbEmbeddingInput(title: string, body: string): string {
  return `${title}\n\n${body}`;
}

// A wrong length throws so the Inngest step retries instead of saving garbage.
export async function embedText(value: string): Promise<number[]> {
  const { embedding } = await embed({ model: openrouter.embedding(EMBEDDING_MODEL), value });
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `[tenant-agent] embedding has ${embedding.length} dimensions, expected ${EMBEDDING_DIMENSIONS}`,
    );
  }
  return embedding;
}

// PostgREST accepts a pgvector in its "[1,2,3]" text form.
export function toPgVector(values: number[]): string {
  return JSON.stringify(values);
}
