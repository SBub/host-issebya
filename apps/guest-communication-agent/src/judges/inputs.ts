import type { ModelMessage } from "ai";
import { CHECK_AVAILABILITY } from "@/tenant-agent/availability-tool";
import { GET_QUOTE } from "@/tenant-agent/quote-tool";
import { SEARCH_KNOWLEDGE_BASE } from "@/tenant-agent/search-tool";

// What a judge sees of a reply: the unit facts of the system prompt, the results of the evidence
// tools (knowledge base search, availability, quote) and the tool calls of the turn. An
// escalate_to_host result is an instruction, not evidence.

const EVIDENCE_TOOLS: ReadonlySet<string> = new Set([
  SEARCH_KNOWLEDGE_BASE,
  CHECK_AVAILABILITY,
  GET_QUOTE,
]);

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
    part.type === "tool-result" && EVIDENCE_TOOLS.has(part.toolName) && part.output.type === "text"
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

// The evidence tool results and tool calls of a stored turn (ReplyTurn.messages, saved as JSON). Anything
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
        typeof part.toolName === "string" &&
        EVIDENCE_TOOLS.has(part.toolName) &&
        output?.type === "text" &&
        typeof output.value === "string"
      ) {
        evidence.searchResults.push(output.value);
      }
    }
  }
  return evidence;
}
