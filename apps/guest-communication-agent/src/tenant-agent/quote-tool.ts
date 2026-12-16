import type { Span } from "@opentelemetry/api";
import { tool } from "ai";
import type { GetStepTools } from "inngest";
import { z } from "zod";
import type { inngest } from "@/lib/inngest";
import { steppedSpan, type TraceAnchor } from "@/lib/tracing";
import type { AgentStore, QuoteErrorCode, QuoteResult } from "@/tenant-agent/agent-db";
import { INVALID_DATES_TEXT, stayErrorText } from "@/tenant-agent/availability-tool";
import { formatPrice } from "@/tenant-agent/prompt";
import { stayDatesSchema } from "@/tenant-agent/stay-dates";

// The price of a stay in the conversation's unit (issue #95, D5), computed in the database in
// integer cents. Read only, so one steppedSpan (see AGENTS.md, tool tiers). The model passes only
// the dates and the guest count: the unit comes from the conversation on the server
// (AgentStore.quoteStay).

export const GET_QUOTE = "get_quote";

const quoteInputSchema = stayDatesSchema.extend({ guests: z.number().int().min(1).max(100) });

export type QuoteInput = z.infer<typeof quoteInputSchema>;

// No execute: the guest-reply loop runs each call in its own step.
export const getQuoteTool = tool({
  description:
    "Get the exact total price of a stay in this unit. Pass checkIn and checkOut as YYYY-MM-DD dates in the property's time zone (checkOut is the departure day) and the number of guests. Call it before stating the price of a stay.",
  inputSchema: quoteInputSchema,
});

export const INVALID_QUOTE_INPUT_TEXT =
  "Invalid quote request: pass checkIn and checkOut as real dates in the form YYYY-MM-DD and guests as a whole number from 1.";

export const NOT_A_BOOKING_TEXT =
  "A quote is not a booking: tell the guest the host will confirm the dates.";

function quoteErrorText(error: QuoteErrorCode): string {
  switch (error) {
    case "invalid_guests":
      return "The number of guests must be at least 1. Ask the guest how many people will stay.";
    case "too_many_guests":
      return "Too many guests for this unit: the maximum number of guests is in the facts. Tell the guest and ask them to adjust the number of guests. Do not give a price.";
    case "invalid_dates":
      return INVALID_DATES_TEXT;
    default:
      return stayErrorText(error);
  }
}

// Consecutive nights at the same price as one line: "3 nights x €70.00".
function nightlyLines(nightly: { date: string; priceCents: number }[], currency: string): string[] {
  const groups: { from: string; count: number; priceCents: number }[] = [];
  for (const night of nightly) {
    const last = groups.at(-1);
    if (last && last.priceCents === night.priceCents) {
      last.count += 1;
    } else {
      groups.push({ from: night.date, count: 1, priceCents: night.priceCents });
    }
  }
  return groups.map(
    (group) =>
      `- ${group.count} ${group.count === 1 ? "night" : "nights"} from ${group.from} x ${formatPrice(group.priceCents, currency)}`,
  );
}

export function formatQuote(input: QuoteInput, result: QuoteResult): string {
  if (!result.ok) {
    return quoteErrorText(result.error);
  }
  return [
    `Quote for check-in ${input.checkIn}, check-out ${input.checkOut}, ${input.guests} ${input.guests === 1 ? "guest" : "guests"}: ${result.nights} ${result.nights === 1 ? "night" : "nights"}.`,
    ...nightlyLines(result.nightly, result.currency),
    `Total: ${formatPrice(result.totalCents, result.currency)}`,
    NOT_A_BOOKING_TEXT,
  ].join("\n");
}

interface QuoteToolDeps {
  store: AgentStore;
}

export interface RunGetQuoteParams {
  input: unknown;
  step: GetStepTools<typeof inngest>;
  stepId: string;
  traceAnchor: TraceAnchor;
  attributes: Record<string, string>;
  deps: QuoteToolDeps;
}

export async function runGetQuote({
  input,
  step,
  stepId,
  traceAnchor,
  attributes,
  deps,
}: RunGetQuoteParams): Promise<string> {
  async function getQuote(span: Span): Promise<string> {
    const parsed = quoteInputSchema.safeParse(input);
    if (!parsed.success) {
      return INVALID_QUOTE_INPUT_TEXT;
    }
    const { checkIn, checkOut, guests } = parsed.data;
    const result = await deps.store.quoteStay(checkIn, checkOut, guests);
    if (result.ok) {
      span.setAttribute("gca.quote_total_cents", result.totalCents);
    } else {
      span.setAttribute("gca.quote_error", result.error);
    }
    return formatQuote(parsed.data, result);
  }
  return steppedSpan(
    step,
    stepId,
    traceAnchor,
    `gen_ai.tool.${GET_QUOTE}`,
    {
      ...attributes,
      "gen_ai.tool.name": GET_QUOTE,
      "gen_ai.operation.name": "execute_tool",
    },
    getQuote,
  );
}
