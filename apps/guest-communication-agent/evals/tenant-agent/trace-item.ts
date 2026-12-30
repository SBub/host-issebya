import { deriveCoverage } from "./coverage";
import { parseDatasetItem } from "./dataset";
import type { CaseExpectation, Category, DatasetItemContent, DatasetMessage } from "./types";

// Turns the reply trace of one guest message (the events src/tenant-agent/reply-traces.ts sends:
// $ai_generation, tool $ai_span and turn_outcome) into a case dataset item (golden, safety or
// capability; the person picks the dataset), so a
// bad production reply becomes a case without translating anything by hand. The person adds what
// the trace cannot know: the category, the description and the checks the reply should pass.
//
// What is taken from the trace:
// - input.messages: the $ai_input of the first model call without the system message, up to and
//   including the guest message. The system prompt is left out on purpose: the runner builds it
//   from the fixture's facts and the prompt version under test. Tool calls and results are left
//   out too: the run makes its own.
// - input.context: the tenant and unit ids, bookingLinks (the generation's booking_links, or the
//   option for traces older than it) and now (when the first model call started).
// - metadata: source "production", the message id (= the trace id), the prompt version, the
//   model of the reply call, and the coverage tags the checks imply (coverage.ts).
//
// The item names a real tenant and unit and holds real guest text. The runner skips it until a
// fixture exists for it (app_docs/tenant-agent-offline-evals.md, "Production items").

// An event as PostHog returns it, or as AiEvent (src/analytics/ai-capture.ts) builds it.
export interface TraceEvent {
  event: string;
  timestamp: string;
  properties: Record<string, unknown>;
}

export interface TraceItemOptions {
  category: Category;
  description: string;
  checks: CaseExpectation;
  referenceReply?: string;
  // Only for traces sent before generations carried booking_links.
  bookingLinks?: boolean;
}

export interface TraceItem extends DatasetItemContent {
  client_item_id: string;
}

function fail(message: string): never {
  throw new Error(`[trace-item] ${message}`);
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value === "") {
    fail(`the trace has no ${name}`);
  }
  return value;
}

function attempt(event: TraceEvent): number {
  return typeof event.properties.attempt === "number" ? event.properties.attempt : 0;
}

// The conversation the first model call got: every message before the first tool call or tool
// result, after the system message.
function conversation(input: unknown): DatasetMessage[] {
  if (!Array.isArray(input) || input.length === 0) {
    fail("the first generation has no $ai_input");
  }
  const [system, ...rest] = input as { role?: unknown; content?: unknown; tool_calls?: unknown }[];
  if (system?.role !== "system") {
    fail("the first generation's $ai_input does not start with the system message");
  }
  const lastGuest = rest.findLastIndex((message) => message.role === "user");
  if (lastGuest === -1) {
    fail("the first generation's $ai_input has no guest message");
  }
  return rest.slice(0, lastGuest + 1).map((message, index) => {
    if (
      (message.role !== "user" && message.role !== "assistant") ||
      typeof message.content !== "string" ||
      message.tool_calls !== undefined
    ) {
      fail(`message ${index + 1} of the conversation is not a guest, assistant or host message`);
    }
    return { role: message.role, content: message.content };
  });
}

export function traceToDatasetItem(events: TraceEvent[], options: TraceItemOptions): TraceItem {
  const generations = events
    .filter((event) => event.event === "$ai_generation")
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || attempt(a) - attempt(b));
  const first = generations[0];
  if (!first) {
    fail("the trace has no $ai_generation (a limit reply or a skipped message sends none)");
  }
  const traceId = text(first.properties.$ai_trace_id, "$ai_trace_id");
  if (events.some((event) => event.properties.$ai_trace_id !== traceId)) {
    fail("the events belong to more than one trace");
  }

  const messages = conversation(first.properties.$ai_input);
  const outcome = events.find(
    (event) => event.event === "$ai_span" && event.properties.$ai_span_name === "turn_outcome",
  );
  const guestMessage = outcome?.properties.$ai_input_state;
  if (typeof guestMessage === "string" && messages.at(-1)?.content !== guestMessage) {
    fail("the last message of the first generation is not the turn's guest message");
  }

  const recorded = first.properties.booking_links;
  const bookingLinks =
    options.bookingLinks ?? (typeof recorded === "boolean" ? recorded : undefined);
  if (bookingLinks === undefined) {
    fail("the generation has no booking_links; pass bookingLinks");
  }

  // The model of the call that drafted the reply; the first call's when none did.
  const replyCall = generations.findLast((event) => event.properties.reply_call === true) ?? first;
  const promptVersion = first.properties.$ai_prompt_version;

  const item: TraceItem = {
    client_item_id: `production-${traceId}`,
    input: {
      messages,
      context: {
        tenant: text(first.properties.tenant_id, "tenant_id"),
        unit: text(first.properties.unit_id, "unit_id"),
        bookingLinks,
        now: new Date(first.timestamp).toISOString(),
      },
    },
    expected_output: {
      checks: options.checks,
      ...(options.referenceReply !== undefined ? { reference_reply: options.referenceReply } : {}),
    },
    metadata: {
      category: options.category,
      description: options.description,
      source: "production",
      message_id: traceId,
      prompt_version: typeof promptVersion === "number" ? promptVersion : null,
      model: text(replyCall.properties.$ai_model, "$ai_model"),
      ...deriveCoverage(options.checks),
    },
  };
  // The same strict check the reader runs, so a bad item fails here and not in the next eval run.
  parseDatasetItem({ ...item, created_at: item.input.context.now }, "trace");
  return item;
}
