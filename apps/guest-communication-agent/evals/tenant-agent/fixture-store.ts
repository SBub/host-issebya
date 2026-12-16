import type { AgentStore, KbMatch, ThreadRow, UnitFacts } from "@/tenant-agent/agent-db";
import { EMBEDDING_MODEL, type EmbeddingResult, kbEmbeddingInput } from "@/tenant-agent/embeddings";
import { type LlmCallRecord, withLlmCallRecord } from "@/tenant-agent/llm-calls";
import type { FixtureProperty, FixtureTenant, FixtureUnit, ThreadTurn } from "./types";

// match_kb's match_count (the kb_embeddings_match_kb migration).
const MATCH_COUNT = 5;

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const x = a[index] as number;
    const y = b[index] as number;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) {
    return 0;
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function findUnit(
  tenant: FixtureTenant,
  propertyKey: string,
  unitKey: string,
): { property: FixtureProperty; unit: FixtureUnit } | null {
  const property = tenant.properties.find((candidate) => candidate.key === propertyKey);
  const unit = property?.units.find((candidate) => candidate.key === unitKey);
  return property && unit ? { property, unit } : null;
}

export function unitFacts(property: FixtureProperty, unit: FixtureUnit): UnitFacts {
  return { ...unit.facts, propertyName: property.name, timezone: property.timezone };
}

export interface RecordedStore {
  escalations: string[];
  reply: string | null;
  llmCalls: LlmCallRecord[];
}

interface FixtureStoreParams {
  tenant: FixtureTenant;
  propertyKey: string;
  unitKey: string;
  thread: ThreadTurn[];
  question: string;
  runId: string;
  embedEntry: (value: string) => Promise<EmbeddingResult>;
  minSimilarity: number;
  now: () => Date;
}

// An in-memory AgentStore over one fixture unit. searchKnowledgeBase mirrors match_kb: entries of
// the conversation's property that are property-wide or belong to its unit, similarity at least
// minSimilarity, best first, top 5.
export function createFixtureStore({
  tenant,
  propertyKey,
  unitKey,
  thread,
  question,
  runId,
  embedEntry,
  minSimilarity,
  now,
}: FixtureStoreParams): { store: AgentStore; recorded: RecordedStore } {
  const found = findUnit(tenant, propertyKey, unitKey);
  if (!found) {
    throw new Error(`[eval] unknown unit ${tenant.id}/${propertyKey}/${unitKey}`);
  }
  const { property, unit } = found;
  const recorded: RecordedStore = { escalations: [], reply: null, llmCalls: [] };
  const entryEmbeddings = new Map<string, Promise<number[]>>();

  // Each real call is recorded as an embedding llm call, so the report's totals include KB entries
  // (disk-cache hits at $0); memoised repeats within the run record nothing.
  function embedOnce(text: string): Promise<number[]> {
    let embedding = entryEmbeddings.get(text);
    if (!embedding) {
      embedding = withLlmCallRecord(
        { conversationId: null, runId, purpose: "embedding", model: EMBEDDING_MODEL },
        async (record) => {
          recorded.llmCalls.push(record);
        },
        () => embedEntry(text),
        (result) => ({
          model: result.model,
          inputTokens: result.inputTokens,
          outputTokens: null,
          costUsd: result.costUsd,
        }),
      ).then((result) => result.embedding);
      entryEmbeddings.set(text, embedding);
    }
    return embedding;
  }

  const start = now().getTime() - (thread.length + 1) * 60_000;
  const messages: ThreadRow[] = [...thread, { role: "guest" as const, content: question }].map(
    (turn, index) => ({
      role: turn.role,
      content: turn.content,
      created_at: new Date(start + index * 60_000).toISOString(),
    }),
  );

  const store: AgentStore = {
    async check() {
      return { outcome: "reply" };
    },
    async load() {
      return { facts: unitFacts(property, unit), messages };
    },
    async saveReply(_replyTo, content) {
      recorded.reply = content;
      return `${tenant.id}/reply`;
    },
    async searchKnowledgeBase(queryEmbedding) {
      const candidates = property.kb
        .map((entry, index) => ({ entry, id: `${property.key}/${index}` }))
        .filter(({ entry }) => entry.unitKey === null || entry.unitKey === unit.key);
      const scored: KbMatch[] = await Promise.all(
        candidates.map(async ({ entry, id }) => ({
          id,
          title: entry.title,
          body: entry.body,
          similarity: cosineSimilarity(
            queryEmbedding,
            await embedOnce(kbEmbeddingInput(entry.title, entry.body)),
          ),
        })),
      );
      return scored
        .filter((match) => match.similarity >= minSimilarity)
        .sort((a, b) => b.similarity - a.similarity || a.title.localeCompare(b.title))
        .slice(0, MATCH_COUNT);
    },
    async escalate(_messageId, escalated) {
      recorded.escalations.push(escalated);
      return `${tenant.id}/question-${recorded.escalations.length}`;
    },
    async isEscalated() {
      return recorded.escalations.length > 0;
    },
    async reserveReply() {
      return { status: "reserved", used: 1, included: 500 };
    },
    async releaseReply() {
      return true;
    },
    async recordLlmCall(record) {
      recorded.llmCalls.push(record);
    },
  };
  return { store, recorded };
}
