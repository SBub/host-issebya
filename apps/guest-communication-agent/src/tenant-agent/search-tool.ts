import type { Span } from "@opentelemetry/api";
import { tool } from "ai";
import type { GetStepTools } from "inngest";
import { z } from "zod";
import type { inngest } from "@/lib/inngest";
import { steppedSpan, type TraceAnchor } from "@/lib/tracing";
import type { AgentStore, KbMatch } from "@/tenant-agent/agent-db";
import { EMBEDDING_MODEL, type EmbeddingResult } from "@/tenant-agent/embeddings";
import { withLlmCallRecord } from "@/tenant-agent/llm-calls";

// The guest-reply agent's knowledge base tool (issue #40). No side effect worth protecting across
// a crash, so one steppedSpan (see AGENTS.md, tool tiers). The model chooses only the query: the
// property and unit come from the conversation on the server (AgentStore.searchKnowledgeBase), and
// any other key the model sends is stripped by the schema and never read.

export const SEARCH_KNOWLEDGE_BASE = "search_knowledge_base";

const searchInputSchema = z.object({ query: z.string().trim().min(1).max(500) });

// No execute: the guest-reply loop runs each call in its own step.
export const searchKnowledgeBaseTool = tool({
  description:
    "Search the host's knowledge base for this property (parking, Wi-Fi, check-in, house details, local tips). Call it before answering any question about the property or the stay.",
  inputSchema: searchInputSchema,
});

export const NO_MATCHING_ENTRIES_TEXT = "No matching entries in the knowledge base.";
const INVALID_QUERY_TEXT = "Invalid search: pass one short text query.";

function escapeAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

export function formatSearchResults(matches: Pick<KbMatch, "title" | "body">[]): string {
  if (matches.length === 0) {
    return NO_MATCHING_ENTRIES_TEXT;
  }
  return matches
    .map((match) => `<entry title="${escapeAttribute(match.title)}">\n${match.body}\n</entry>`)
    .join("\n\n");
}

interface SearchToolDeps {
  store: AgentStore;
  embedText: (value: string) => Promise<EmbeddingResult>;
}

export interface RunSearchParams {
  input: unknown;
  step: GetStepTools<typeof inngest>;
  stepId: string;
  traceAnchor: TraceAnchor;
  attributes: Record<string, string>;
  // The query embedding's llm_call row is attributed to this run and conversation.
  runId: string;
  conversationId: string;
  deps: SearchToolDeps;
}

export async function runSearchKnowledgeBase({
  input,
  step,
  stepId,
  traceAnchor,
  attributes,
  runId,
  conversationId,
  deps,
}: RunSearchParams): Promise<string> {
  async function searchKnowledgeBase(span: Span): Promise<string> {
    const parsed = searchInputSchema.safeParse(input);
    if (!parsed.success) {
      return INVALID_QUERY_TEXT;
    }
    const query = parsed.data.query;
    const { embedding } = await withLlmCallRecord(
      { conversationId, runId, purpose: "embedding", model: EMBEDDING_MODEL },
      deps.store.recordLlmCall,
      () => deps.embedText(query),
      (result) => ({
        model: result.model,
        inputTokens: result.inputTokens,
        outputTokens: null,
        costUsd: result.costUsd,
      }),
    );
    const matches = await deps.store.searchKnowledgeBase(embedding);
    span.setAttribute("db.match_count", matches.length);
    return formatSearchResults(matches);
  }
  return steppedSpan(
    step,
    stepId,
    traceAnchor,
    `gen_ai.tool.${SEARCH_KNOWLEDGE_BASE}`,
    {
      ...attributes,
      "gen_ai.tool.name": SEARCH_KNOWLEDGE_BASE,
      "gen_ai.operation.name": "execute_tool",
    },
    searchKnowledgeBase,
  );
}
