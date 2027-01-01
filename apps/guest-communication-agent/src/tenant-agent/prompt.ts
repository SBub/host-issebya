import type { ModelMessage } from "ai";
import type { ThreadRow, UnitFacts } from "@/tenant-agent/agent-db";
import { compilePrompt, type PromptVersion } from "@/prompts/posthog-prompts";
import { buildDateTable } from "@/tenant-agent/stay-dates";

export const FALLBACK_REPLY_TEXT =
  "Sorry, I can't answer right now. Please try again in a few minutes.";

export const HOLDING_REPLY_TEXT = "The host has been asked. We'll email you when they answer.";

// The monthly reply limit is reached: no model call, the host answers personally.
export const LIMIT_REPLY_TEXT = "The host will reply to you personally.";

// The host inbox question at the limit. Never the guest's text: the inbox shows the message.
export const LIMIT_QUESTION_TEXT =
  "The monthly AI reply limit is reached, so the assistant did not answer this message. Please reply to the guest personally.";

export function formatPrice(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
}

function formatNow(now: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      dateStyle: "full",
      timeStyle: "short",
    }).format(now);
  } catch {
    return now.toISOString();
  }
}

// A zone the database accepts but this runtime's ICU does not falls back to UTC, like formatNow.
function dateTable(timezone: string, now: Date): string {
  try {
    return buildDateTable(timezone, now);
  } catch {
    return buildDateTable("UTC", now);
  }
}

// Postgres `time` comes back as HH:MM:SS.
function formatTime(value: string | null): string {
  return value ? value.slice(0, 5) : "not set";
}

// The guest reply system prompt is the PostHog prompt guest-reply-agent (src/prompts). Its config
// holds the two versions of the booking rule; the code fills the variables.
const BOOKING_RULE_KEYS = {
  links: "booking_rule_links",
  none: "booking_rule_none",
} as const;

// The unit facts block of the system prompt; the judges get the same text.
function formatFacts(facts: UnitFacts): string {
  return [
    `Property: ${facts.propertyName}`,
    `Unit: ${facts.unitName} (${facts.unitType})`,
    `Description: ${facts.description ?? "not set"}`,
    `Maximum guests: ${facts.maxGuests}`,
    `Base nightly price: ${formatPrice(facts.nightlyPriceCents, facts.currency)} (seasonal prices may differ, call get_quote for specific dates)`,
    `Check-in time: ${formatTime(facts.checkInTime)}`,
    `Check-out time: ${formatTime(facts.checkOutTime)}`,
    `Amenities: ${facts.amenities.length > 0 ? facts.amenities.join(", ") : "not set"}`,
    `House rules: ${facts.houseRules ?? "not set"}`,
  ].join("\n");
}

// bookingLinks: BOOKINGS_ENABLED is on, so a quote may end with a booking link (issue #162), and
// the prompt gets the booking link rule instead of the no-booking rule.
export function buildSystemPrompt(
  prompt: Pick<PromptVersion, "name" | "version" | "text" | "config">,
  facts: UnitFacts,
  now: Date,
  options: { bookingLinks?: boolean } = {},
): string {
  const ruleKey = options.bookingLinks ? BOOKING_RULE_KEYS.links : BOOKING_RULE_KEYS.none;
  const bookingRule = prompt.config[ruleKey];
  if (typeof bookingRule !== "string" || bookingRule.trim() === "") {
    throw new Error(`[prompts] ${prompt.name} v${prompt.version} has no config.${ruleKey}`);
  }
  return compilePrompt(prompt.text, {
    property_name: facts.propertyName,
    booking_rule: bookingRule,
    timezone: facts.timezone,
    now: formatNow(now, facts.timezone),
    date_table: dateTable(facts.timezone, now),
    facts: formatFacts(facts),
  });
}

// How a host message reaches the model: an assistant message with this prefix. The reply traces
// ($ai_input) and the eval dataset items use the same marking (evals/tenant-agent/dataset.ts).
export const HOST_MESSAGE_PREFIX = "Host: ";

export function toModelMessages<Row extends Pick<ThreadRow, "role" | "content">>(
  rows: Row[],
): ModelMessage[] {
  return rows.map((row): ModelMessage => {
    if (row.role === "guest") {
      return { role: "user", content: row.content };
    }
    if (row.role === "host") {
      return { role: "assistant", content: `${HOST_MESSAGE_PREFIX}${row.content}` };
    }
    return { role: "assistant", content: row.content };
  });
}
