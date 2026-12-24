import {
  AVAILABLE_PREFIX,
  NOT_AVAILABLE_PREFIX,
  stayErrorText,
} from "@/tenant-agent/availability-tool";
import type { AvailabilityClaim } from "@/tenant-agent/reply-tool";
import type { StayDates } from "@/tenant-agent/stay-dates";
import { normalizeText, parseStays } from "@/tenant-agent/stay-text";

// Every reply's full date ranges are compared with its availability_claims, the definite
// check_availability results of this run and the guest's own confirmed stays. A claim must match
// the result for exactly its dates: "available" needs "Available:", "not_available" needs "Not
// available:", "cannot_check" needs the in the past or too far ahead result. Every range the reply
// names whose result in this run is not "Available:" must be claimed, whatever the wording. The
// word list only decides whether a named range with no result needs a server-side check; claims
// other than the guest's own stays and quoted stays without a result are checked too, and a claim on
// the guest's own stay with no result holds. On the first pass a missing or wrong claim gets
// one regeneration whose reminder states each stay's result and asks the text to agree; the guard
// still reads claims, never the text against the results. A mismatched claim on the guest's own
// stay is never regenerated and holds. After the guard's check, every range it checked or asked to
// claim that the reply names must be claimed and match. A missing or invalid structured reply holds.

// stays: ranges with no result in this run, checked server-side; never a claim on the guest's own
// stay. unclaimed: named ranges whose result is not "Available:" and that have no claim, plus, on
// the first pass, claims other than the guest's own stays whose value does not match their result;
// never re-checked.
export type GuardDecision =
  | { action: "send" }
  | { action: "check"; stays: StayDates[]; unclaimed: StayDates[] }
  | { action: "escalate" };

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
  // The guest's confirmed stays on this unit: the calendar reports them as busy, so a reply about
  // the guest's own stay is never checked.
  ownStays: StayDates[];
  // Stays the guard checked before this reply was regenerated; each one the reply names must be
  // claimed.
  guardChecked?: StayDates[];
}

// The backstop's only word list, tested on normalizeText output. Booked and reserved words are not
// in it: they describe the guest's own booking.
const AVAILABILITY_WORD_PATTERN =
  /\b(?:available|unavailable|availability|vacant|taken|disponivel|disponiveis|disponibilidade|livre|livres|disponible|disponibilidad|libre|libres|frei|verfugbar)\b|\bocupad|\b(?:is|are|be|still|it)\s+free\b|\bfree\s+(?:from|on|for|between)\b/;

function stayKey(stay: StayDates): string {
  return `${stay.checkIn}|${stay.checkOut}`;
}

function resultsByStay(checked: StayDates[], checkedResults: string[]): Map<string, string> {
  const results = new Map<string, string>();
  for (const [index, stay] of checked.entries()) {
    results.set(stayKey(stay), checkedResults[index] ?? "");
  }
  return results;
}

function claimMatches(claim: AvailabilityClaim, result: string): boolean {
  switch (claim.claim) {
    case "available":
      return result.startsWith(AVAILABLE_PREFIX);
    case "not_available":
      return result.startsWith(NOT_AVAILABLE_PREFIX);
    case "cannot_check":
      return result === stayErrorText("in_the_past") || result === stayErrorText("too_far_ahead");
  }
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

  const results = resultsByStay(input.checked, input.checkedResults);
  const claimKeys = new Set(claims.map(stayKey));
  const ownKeys = new Set(input.ownStays.map(stayKey));
  const named = parseStays(input.replyText, input.today);
  const unclaimedByKey = new Map<string, StayDates>();
  for (const stay of named) {
    const key = stayKey(stay);
    const result = results.get(key);
    if (
      result !== undefined &&
      !result.startsWith(AVAILABLE_PREFIX) &&
      !claimKeys.has(key) &&
      !ownKeys.has(key)
    ) {
      unclaimedByKey.set(key, { checkIn: stay.checkIn, checkOut: stay.checkOut });
    }
  }
  if (input.guardChecked === undefined) {
    for (const claim of claims) {
      const key = stayKey(claim);
      const result = results.get(key);
      if (result !== undefined && !ownKeys.has(key) && !claimMatches(claim, result)) {
        unclaimedByKey.set(key, { checkIn: claim.checkIn, checkOut: claim.checkOut });
      }
    }
  }
  const unclaimed = [...unclaimedByKey.values()];
  const unbacked = backstopStays(input.replyText, input.today).filter((stay) => {
    const key = stayKey(stay);
    return !claimKeys.has(key) && !ownKeys.has(key) && !results.has(key);
  });

  const toVerify = new Map<string, StayDates>();
  for (const claim of claims) {
    const key = stayKey(claim);
    if (!results.has(key) && !ownKeys.has(key)) {
      toVerify.set(key, { checkIn: claim.checkIn, checkOut: claim.checkOut });
    }
  }
  for (const stay of input.quoted ? input.requested : []) {
    const key = stayKey(stay);
    if (!results.has(key)) {
      toVerify.set(key, { checkIn: stay.checkIn, checkOut: stay.checkOut });
    }
  }
  for (const stay of unbacked) {
    toVerify.set(stayKey(stay), { checkIn: stay.checkIn, checkOut: stay.checkOut });
  }
  if (toVerify.size > 0 || unclaimed.length > 0) {
    return { action: "check", stays: [...toVerify.values()], unclaimed };
  }

  const namedKeys = new Set(named.map(stayKey));
  const guardCheckedUnclaimed = (input.guardChecked ?? []).some(
    (stay) => namedKeys.has(stayKey(stay)) && !claimKeys.has(stayKey(stay)),
  );
  if (guardCheckedUnclaimed) {
    return { action: "escalate" };
  }

  const matches = claims.every((claim) => claimMatches(claim, results.get(stayKey(claim)) ?? ""));
  return matches ? { action: "send" } : { action: "escalate" };
}

function resultLabel(result: string): string {
  if (result.startsWith(AVAILABLE_PREFIX)) return "available";
  if (result.startsWith(NOT_AVAILABLE_PREFIX)) return "not available";
  if (result === stayErrorText("in_the_past")) return "in the past";
  if (result === stayErrorText("too_far_ahead")) return "too far ahead";
  return "cannot be confirmed";
}

export function claimsReminder(
  stays: StayDates[],
  checked: StayDates[],
  checkedResults: string[],
): string {
  const results = resultsByStay(checked, checkedResults);
  const entries = stays
    .map(
      (stay) =>
        `${stay.checkIn} to ${stay.checkOut}: ${resultLabel(results.get(stayKey(stay)) ?? "")}`,
    )
    .join("; ");
  return `Your reply names these stays. Their check results: ${entries}. The reply text must say the same, and list each one in availability_claims with that value (cannot_check for in the past or too far ahead).`;
}
