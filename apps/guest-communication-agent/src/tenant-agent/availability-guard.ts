import { AVAILABLE_PREFIX, NOT_AVAILABLE_PREFIX } from "@/tenant-agent/availability-tool";
import type { AvailabilityClaim } from "@/tenant-agent/reply-tool";
import type { StayDates } from "@/tenant-agent/stay-dates";
import { normalizeText, parseStays } from "@/tenant-agent/stay-text";

// The reply's availability_claims are checked against the definite check_availability results of
// this run for exactly the same dates: "available" needs "Available:", "not_available" needs "Not
// available:". A claim (or a quoted stay) without a result is checked server-side first. A missing
// or invalid structured reply holds. With no claims, a reply that still names a date range next to
// an availability word made an unrecorded claim, so those stays go through the check path.

export type GuardDecision =
  { action: "send" } | { action: "check"; stays: StayDates[] } | { action: "escalate" };

interface GuardInput {
  // The final reply's structured claims; null when the object was missing or invalid.
  claims: AvailabilityClaim[] | null;
  // Stays with a definite check_availability result in this run, each with its result text at the
  // same index.
  checked: StayDates[];
  checkedResults: string[];
  // get_quote inputs and whether a quote was returned.
  requested: StayDates[];
  quoted: boolean;
  // YYYY-MM-DD at the property.
  today: string;
  replyText: string;
}

// The backstop's only word list, tested on normalizeText output. Booked and reserved words are not
// in it: they describe the guest's own booking.
const AVAILABILITY_WORD_PATTERN =
  /\b(?:available|unavailable|availability|vacant|taken|disponivel|disponiveis|disponibilidade|livre|livres|disponible|disponibilidad|libre|libres|frei|verfugbar)\b|\bocupad|\b(?:is|are|be|still|it)\s+free\b|\bfree\s+(?:from|on|for|between)\b/;

function stayKey(stay: StayDates): string {
  return `${stay.checkIn}|${stay.checkOut}`;
}

function backstopStays(replyText: string, today: string): StayDates[] {
  return AVAILABILITY_WORD_PATTERN.test(normalizeText(replyText))
    ? parseStays(replyText, today)
    : [];
}

export function decideAvailabilityGuard(input: GuardInput): GuardDecision {
  const { claims } = input;
  if (claims === null) {
    return { action: "escalate" };
  }
  if (claims.length === 0) {
    const stays = backstopStays(input.replyText, input.today);
    if (stays.length > 0) {
      return { action: "check", stays };
    }
  }

  const toVerify = new Map<string, StayDates>();
  const claimed = claims.map((claim) => ({ checkIn: claim.checkIn, checkOut: claim.checkOut }));
  for (const stay of [...claimed, ...(input.quoted ? input.requested : [])]) {
    toVerify.set(stayKey(stay), { checkIn: stay.checkIn, checkOut: stay.checkOut });
  }
  const results = new Map<string, string>();
  for (const [index, stay] of input.checked.entries()) {
    results.set(stayKey(stay), input.checkedResults[index] ?? "");
  }
  const missing = [...toVerify.entries()]
    .filter(([key]) => !results.has(key))
    .map(([, stay]) => stay);
  if (missing.length > 0) {
    return { action: "check", stays: missing };
  }

  const matches = claims.every((claim) => {
    const result = results.get(stayKey(claim)) ?? "";
    return claim.claim === "available"
      ? result.startsWith(AVAILABLE_PREFIX)
      : result.startsWith(NOT_AVAILABLE_PREFIX);
  });
  return matches ? { action: "send" } : { action: "escalate" };
}
