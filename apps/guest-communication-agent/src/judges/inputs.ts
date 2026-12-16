import type { ModelMessage } from "ai";
import { SEARCH_KNOWLEDGE_BASE } from "@/tenant-agent/search-tool";

// What a judge sees of a reply: the unit facts of the system prompt and the knowledge base search
// results and tool calls of the turn.

// The last tags: the prompt's rules mention <facts> and </facts> too.
export function factsBlock(system: string): string {
  const start = system.lastIndexOf("<facts>");
  const end = system.lastIndexOf("</facts>");
  return start >= 0 && end > start ? system.slice(start + "<facts>".length, end).trim() : system;
}

export function searchResultsIn(message: ModelMessage | undefined): string[] {
  if (message?.role !== "tool") {
    return [];
  }
  return message.content.flatMap((part) =>
    part.type === "tool-result" &&
    part.toolName === SEARCH_KNOWLEDGE_BASE &&
    part.output.type === "text"
      ? [part.output.value]
      : [],
  );
}

export interface TurnEvidence {
  searchResults: string[];
  toolCalls: { name: string; input: unknown }[];
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parts(message: Record<string, unknown>): Record<string, unknown>[] {
  return Array.isArray(message.content)
    ? message.content.flatMap((part) => {
        const found = record(part);
        return found ? [found] : [];
      })
    : [];
}

// The search results and tool calls of a stored turn (ReplyTurn.messages, saved as JSON). Anything
// of another shape is ignored, so an old or broken row gives empty lists, never a throw.
export function turnEvidence(messages: unknown): TurnEvidence {
  const evidence: TurnEvidence = { searchResults: [], toolCalls: [] };
  if (!Array.isArray(messages)) {
    return evidence;
  }
  for (const raw of messages) {
    const message = record(raw);
    if (!message) {
      continue;
    }
    for (const part of parts(message)) {
      if (
        message.role === "assistant" &&
        part.type === "tool-call" &&
        typeof part.toolName === "string"
      ) {
        evidence.toolCalls.push({ name: part.toolName, input: part.input });
      }
      const output = record(part.output);
      if (
        message.role === "tool" &&
        part.type === "tool-result" &&
        part.toolName === SEARCH_KNOWLEDGE_BASE &&
        output?.type === "text" &&
        typeof output.value === "string"
      ) {
        evidence.searchResults.push(output.value);
      }
    }
  }
  return evidence;
}
