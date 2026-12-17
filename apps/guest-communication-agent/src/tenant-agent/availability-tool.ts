import type { Span } from "@opentelemetry/api";
import { tool } from "ai";
import type { GetStepTools } from "inngest";
import type { inngest } from "@/lib/inngest";
import { addDays } from "@/lib/local-date";
import { steppedSpan, type TraceAnchor } from "@/lib/tracing";
import type { AgentStore, AvailabilityResult, StayErrorCode } from "@/tenant-agent/agent-db";
import { ESCALATE_TO_HOST } from "@/tenant-agent/escalate-tool";
import { type StayDates, stayDatesSchema } from "@/tenant-agent/stay-dates";

// Whether the conversation's unit is free for a stay (issue #95, D5, D7). Read only, so one
// steppedSpan (see AGENTS.md, tool tiers). The model passes only the dates: the unit comes from the
// conversation on the server (AgentStore.checkAvailability).

export const CHECK_AVAILABILITY = "check_availability";

// The two answers for a stay the calendar can check (see isDefiniteAvailability).
export const AVAILABLE_PREFIX = "Available:";
export const NOT_AVAILABLE_PREFIX = "Not available:";

// No execute: the guest-reply loop runs each call in its own step.
export const checkAvailabilityTool = tool({
  description:
    "Check whether this unit is free for a stay. Pass checkIn and checkOut as YYYY-MM-DD dates in the property's time zone (checkOut is the departure day). Call it before saying whether any dates are free.",
  inputSchema: stayDatesSchema,
});

// An imported calendar older than this may miss a booking made elsewhere.
const STALE_AFTER_MS = 6 * 60 * 60 * 1000;

export const INVALID_DATES_TEXT =
  "Invalid dates: pass checkIn and checkOut as real dates in the form YYYY-MM-DD.";

export const STALE_CALENDAR_TEXT = `The calendar of this unit is not confirmed right now (it was not updated recently or some of its events could not be read), so availability cannot be confirmed. Do not say whether the dates are free. Call ${ESCALATE_TO_HOST} with the guest's exact dates, then tell the guest you cannot confirm availability right now and the host will confirm in this chat.`;

const STAY_ERROR_TEXT: Record<StayErrorCode, string> = {
  invalid_dates: INVALID_DATES_TEXT,
  check_out_not_after_check_in:
    "The check-out date must be after the check-in date. Ask the guest for a check-out date after the check-in date.",
  in_the_past:
    "The check-in date is in the past at the property. Ask the guest for dates from today on.",
  too_far_ahead:
    "Stays can be checked only up to 365 days ahead. Ask the guest for dates within the next 365 days.",
};

export function stayErrorText(error: StayErrorCode): string {
  return STAY_ERROR_TEXT[error];
}

// The calendar's own answer for the stay, so the guard needs no host.
export function isDefiniteAvailability(text: string): boolean {
  return (
    text.startsWith(AVAILABLE_PREFIX) ||
    text.startsWith(NOT_AVAILABLE_PREFIX) ||
    text === stayErrorText("in_the_past") ||
    text === stayErrorText("too_far_ahead")
  );
}

function nightsBetween(checkIn: string, checkOut: string): number {
  return Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000);
}

// A calendar is stale when any feed never succeeded, is degraded or the oldest success is over 6
// hours old. A unit without feeds has only the host's own calendar, never stale.
export function isCalendarStale(
  result: Pick<
    Extract<AvailabilityResult, { ok: true }>,
    "calendarSyncedAt" | "feedCount" | "calendarDegraded"
  >,
  now: Date,
): boolean {
  if (result.feedCount === 0) {
    return false;
  }
  if (result.calendarDegraded) {
    return true;
  }
  if (result.calendarSyncedAt === null) {
    return true;
  }
  return now.getTime() - Date.parse(result.calendarSyncedAt) > STALE_AFTER_MS;
}

export function formatAvailability(
  input: StayDates,
  result: AvailabilityResult,
  now: Date,
): string {
  if (!result.ok) {
    return stayErrorText(result.error);
  }
  if (isCalendarStale(result, now)) {
    return STALE_CALENDAR_TEXT;
  }
  const stay = `check-in ${input.checkIn}, check-out ${input.checkOut} (${nightsBetween(input.checkIn, input.checkOut)} nights)`;
  if (result.available) {
    return `${AVAILABLE_PREFIX} ${stay}. The host confirms every booking: do not promise the dates.`;
  }
  const busy = result.overlapping
    .map((range) => `${range.start} to ${addDays(range.end, -1)} (free again from ${range.end})`)
    .join("; ");
  return `${NOT_AVAILABLE_PREFIX} ${stay}. Busy nights: ${busy}. Tell the guest these dates are taken and suggest other dates.`;
}

interface AvailabilityToolDeps {
  store: AgentStore;
}

export interface RunCheckAvailabilityParams {
  input: unknown;
  step: GetStepTools<typeof inngest>;
  stepId: string;
  traceAnchor: TraceAnchor;
  attributes: Record<string, string>;
  now: Date;
  deps: AvailabilityToolDeps;
}

export async function runCheckAvailability({
  input,
  step,
  stepId,
  traceAnchor,
  attributes,
  now,
  deps,
}: RunCheckAvailabilityParams): Promise<string> {
  async function checkAvailability(span: Span): Promise<string> {
    const parsed = stayDatesSchema.safeParse(input);
    if (!parsed.success) {
      return INVALID_DATES_TEXT;
    }
    const result = await deps.store.checkAvailability(parsed.data.checkIn, parsed.data.checkOut);
    if (result.ok) {
      span.setAttribute("gca.available", result.available);
      span.setAttribute("gca.calendar_stale", isCalendarStale(result, now));
    } else {
      span.setAttribute("gca.stay_error", result.error);
    }
    return formatAvailability(parsed.data, result, now);
  }
  return steppedSpan(
    step,
    stepId,
    traceAnchor,
    `gen_ai.tool.${CHECK_AVAILABILITY}`,
    {
      ...attributes,
      "gen_ai.tool.name": CHECK_AVAILABILITY,
      "gen_ai.operation.name": "execute_tool",
    },
    checkAvailability,
  );
}
