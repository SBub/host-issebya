import type { Span } from "@opentelemetry/api";
import { tool } from "ai";
import type { GetStepTools } from "inngest";
import { z } from "zod";
import type { inngest } from "@/lib/inngest";
import { steppedSpan, type TraceAnchor } from "@/lib/tracing";
import type { AgentStore, KbMatch, KbSearchResult } from "@/tenant-agent/agent-db";
import { EMBEDDING_MODEL, type EmbeddingResult } from "@/tenant-agent/embeddings";
import { withLlmCallRecord } from "@/tenant-agent/llm-calls";

// The guest-reply agent's knowledge base tool (issue #40). No side effect worth protecting across
// a crash, so one steppedSpan (see AGENTS.md, tool tiers). The model chooses only the query: the
// property and unit come from the conversation on the server (AgentStore.searchKnowledgeBase), and
// any other key the model sends is stripped by the schema and never read. A ticked whole-property
// entry never reaches the model: the tool only appends PRIVATE_ENTRY_NOTICE when one ranked inside
// the top results, and reports privateTopMatch when one ranked first, so guest-reply withholds.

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

export const PRIVATE_ENTRY_NOTICE =
  "An entry that matches this question is visible only to the host. If the guest needs it, call escalate_to_host with the guest's question. Never guess it.";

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

export interface SearchOutcome {
  text: string;
  // A ticked whole-property entry ranked first: the reply is withheld and the question escalated.
  privateTopMatch: boolean;
}

function searchOutcome({ matches, privateShared }: KbSearchResult): SearchOutcome {
  const privateTopMatch = privateShared.some((entry) => entry.rank === 1);
  if (privateShared.length === 0) {
    return { text: formatSearchResults(matches), privateTopMatch };
  }
  if (matches.length === 0) {
    return { text: PRIVATE_ENTRY_NOTICE, privateTopMatch };
  }
  return { text: `${formatSearchResults(matches)}\n\n${PRIVATE_ENTRY_NOTICE}`, privateTopMatch };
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
}: RunSearchParams): Promise<SearchOutcome> {
  async function searchKnowledgeBase(span: Span): Promise<SearchOutcome> {
    const parsed = searchInputSchema.safeParse(input);
    if (!parsed.success) {
      return { text: INVALID_QUERY_TEXT, privateTopMatch: false };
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
    const result = await deps.store.searchKnowledgeBase(embedding);
    span.setAttribute("db.match_count", result.matches.length);
    span.setAttribute("db.private_match_count", result.privateShared.length);
    return searchOutcome(result);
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
