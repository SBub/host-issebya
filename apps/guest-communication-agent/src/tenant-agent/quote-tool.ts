import type { Span } from "@opentelemetry/api";
import { tool } from "ai";
import type { GetStepTools } from "inngest";
import { z } from "zod";
import type { inngest } from "@/lib/inngest";
import { steppedSpan, type TraceAnchor } from "@/lib/tracing";
import type { AgentStore, QuoteErrorCode, QuoteResult } from "@/tenant-agent/agent-db";
import { BOOKING_LINK_NOTE, bookingLink } from "@/tenant-agent/booking-link";
import {
  INVALID_DATES_TEXT,
  isCalendarStale,
  STALE_CALENDAR_TEXT,
  stayErrorText,
} from "@/tenant-agent/availability-tool";
import { formatPrice } from "@/tenant-agent/prompt";
import { stayDatesSchema } from "@/tenant-agent/stay-dates";

// The price of a stay in the conversation's unit (issue #95, D5), computed in the database in
// integer cents. Read only, so one steppedSpan (see AGENTS.md, tool tiers). The model passes only
// the dates and the guest count: the unit comes from the conversation on the server
// (AgentStore.quoteStay). Availability and calendar staleness are checked first (issue #114): busy
// or unconfirmed dates get no price, so the tool decides, not the prompt.

export const GET_QUOTE = "get_quote";

// The first words of a returned quote; every other result is an error or a refusal.
export const QUOTE_HEADING = "Quote for";

const quoteInputSchema = stayDatesSchema.extend({ guests: z.number().int().min(1).max(100) });

export type QuoteInput = z.infer<typeof quoteInputSchema>;

// No execute: the guest-reply loop runs each call in its own step.
export const getQuoteTool = tool({
  description:
    "Get the exact total price of a stay in this unit. Pass checkIn and checkOut as YYYY-MM-DD dates in the property's time zone (checkOut is the departure day) and the number of guests. Call it before stating the price of a stay, together with check_availability for the same dates. Returns no price for dates that are busy or cannot be confirmed.",
  inputSchema: quoteInputSchema,
});

export const INVALID_QUOTE_INPUT_TEXT =
  "Invalid quote request: pass checkIn and checkOut as real dates in the form YYYY-MM-DD and guests as a whole number from 1.";

export const QUOTE_NOT_AVAILABLE_TEXT =
  "Not available: these dates overlap busy nights, so no price can be given. Do not give a price. Tell the guest these dates are taken and suggest other dates.";

export const NOT_A_BOOKING_TEXT =
  "A quote is not a booking: tell the guest the host will confirm the dates.";

export const BOOKING_HORIZON_TEXT =
  "Online booking opens 90 days ahead, so there is no booking link for these dates. Tell the guest they can book online closer to the stay or ask the host.";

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

type Night = { date: string; priceCents: number; period: string | null };

function nightsText(count: number): string {
  return `${count} ${count === 1 ? "night" : "nights"}`;
}

// Consecutive nights at the same price and period as one line, naming the seasonal period:
// "- 2 nights from 2027-02-20 x €90.00 (Carnival)". The base price stays unnamed.
function nightlyLines(nightly: Night[], currency: string): string[] {
  const groups: { from: string; count: number; priceCents: number; period: string | null }[] = [];
  for (const night of nightly) {
    const last = groups.at(-1);
    if (last && last.priceCents === night.priceCents && last.period === night.period) {
      last.count += 1;
    } else {
      groups.push({
        from: night.date,
        count: 1,
        priceCents: night.priceCents,
        period: night.period,
      });
    }
  }
  return groups.map(
    (group) =>
      `- ${nightsText(group.count)} from ${group.from} x ${formatPrice(group.priceCents, currency)}${group.period === null ? "" : ` (${group.period})`}`,
  );
}

// "a", "a and b", "a, b and c".
function joinAnd(parts: string[]): string {
  return parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

// One line for a stay with more than one nightly price: the nights per price, in order of first
// appearance. Null for a single price.
function mixedRatesLine(nightly: Night[], currency: string): string | null {
  const counts = new Map<number, number>();
  for (const night of nightly) {
    counts.set(night.priceCents, (counts.get(night.priceCents) ?? 0) + 1);
  }
  if (counts.size < 2) {
    return null;
  }
  const parts = [...counts].map(
    ([priceCents, count]) => `${nightsText(count)} at ${formatPrice(priceCents, currency)}`,
  );
  return `Mixed rates: ${joinAnd(parts)}. Explain this briefly to the guest.`;
}

// link: the booking page of the stay (bookings on, the unit bookable and the check-out within the
// booking horizon), else null. beyondHorizon: the unit is bookable but the check-out is past the
// horizon, so the quote says when online booking opens.
export function formatQuote(
  input: QuoteInput,
  result: QuoteResult,
  link: string | null = null,
  beyondHorizon = false,
): string {
  if (!result.ok) {
    return quoteErrorText(result.error);
  }
  const mixed = mixedRatesLine(result.nightly, result.currency);
  return [
    `${QUOTE_HEADING} check-in ${input.checkIn}, check-out ${input.checkOut}, ${input.guests} ${input.guests === 1 ? "guest" : "guests"}: ${nightsText(result.nights)}.`,
    ...nightlyLines(result.nightly, result.currency),
    ...(mixed === null ? [] : [mixed]),
    `Total: ${formatPrice(result.totalCents, result.currency)}`,
    ...(link !== null
      ? [`Book: ${link}`, BOOKING_LINK_NOTE]
      : beyondHorizon
        ? [BOOKING_HORIZON_TEXT, NOT_A_BOOKING_TEXT]
        : [NOT_A_BOOKING_TEXT]),
  ].join("\n");
}

interface QuoteToolDeps {
  store: AgentStore;
  // The web app's base URL while BOOKINGS_ENABLED is on (bookingLinkBaseFromEnv), else null.
  bookingLinkBase: string | null;
}

export interface RunGetQuoteParams {
  input: unknown;
  step: GetStepTools<typeof inngest>;
  stepId: string;
  traceAnchor: TraceAnchor;
  attributes: Record<string, string>;
  now: Date;
  deps: QuoteToolDeps;
}

export async function runGetQuote({
  input,
  step,
  stepId,
  traceAnchor,
  attributes,
  now,
  deps,
}: RunGetQuoteParams): Promise<string> {
  async function getQuote(span: Span): Promise<string> {
    const parsed = quoteInputSchema.safeParse(input);
    if (!parsed.success) {
      return INVALID_QUOTE_INPUT_TEXT;
    }
    const { checkIn, checkOut, guests } = parsed.data;
    const availability = await deps.store.checkAvailability(checkIn, checkOut);
    if (!availability.ok) {
      span.setAttribute("gca.stay_error", availability.error);
      return stayErrorText(availability.error);
    }
    const stale = isCalendarStale(availability, now);
    span.setAttribute("gca.available", availability.available);
    span.setAttribute("gca.calendar_stale", stale);
    if (stale) {
      return STALE_CALENDAR_TEXT;
    }
    if (!availability.available) {
      return QUOTE_NOT_AVAILABLE_TEXT;
    }
    const result = await deps.store.quoteStay(checkIn, checkOut, guests);
    if (!result.ok) {
      span.setAttribute("gca.quote_error", result.error);
      return formatQuote(parsed.data, result);
    }
    span.setAttribute("gca.quote_total_cents", result.totalCents);
    if (deps.bookingLinkBase === null) {
      return formatQuote(parsed.data, result);
    }
    const { unitId, bookable } = await deps.store.unitBookable();
    span.setAttribute("gca.bookable", bookable);
    if (!bookable) {
      return formatQuote(parsed.data, result);
    }
    const horizon = await deps.store.bookingHorizon();
    span.setAttribute("gca.booking_horizon", horizon);
    // ISO dates compare as strings; the same rule as the page's too_far_ahead_for_booking.
    if (checkOut > horizon) {
      return formatQuote(parsed.data, result, null, true);
    }
    return formatQuote(parsed.data, result, bookingLink(deps.bookingLinkBase, unitId, parsed.data));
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
