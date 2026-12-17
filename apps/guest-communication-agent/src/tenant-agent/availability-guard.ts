import type { StayDates } from "@/tenant-agent/stay-dates";
import { mentionsDate, normalizeText, parseStays } from "@/tenant-agent/stay-text";

// A reply with an availability word, or a quote, is sent only when every stay it, the guest's
// latest message or get_quote names had a definite check_availability result in this run. With no
// stay to check and nothing confirmed, a reply to an availability question is held for the host;
// a reply without a stay claim ("check-in is available from 15:00", "tell me your dates") is sent.

export type GuardDecision =
  { action: "send" } | { action: "check"; stays: StayDates[] } | { action: "escalate" };

interface GuardInput {
  // Stays with a definite check_availability result in this run.
  checked: StayDates[];
  // get_quote inputs.
  requested: StayDates[];
  quoted: boolean;
  // check_availability or get_quote was called in this run.
  calendarToolRan: boolean;
  guestText: string;
  // YYYY-MM-DD at the property.
  today: string;
  replyText: string;
}

const CLAIM_PATTERN =
  /\b(?:available|unavailable|availability|vacant|booked|taken|reserved|disponivel|disponiveis|disponibilidade|livre|livres|reservado|reservada|reservados|reservadas|disponible|disponibilidad|libre|libres|frei|verfugbar)\b|\bocupad|\b(?:is|are|be|still|it)\s+free\b|\bfree\s+(?:from|on|for|between)\b/;

const ASK_DATES_PATTERN =
  /\b(?:tell|send|share|give|let me know)\b[^.!?]*\bdates?\b|\b(?:which|what)\s+dates\b|\b(?:diga|envie|indique|informe|partilhe)\b[^.!?]*\bdatas?\b|\bquais\s+as\s+datas\b|\bquais\s+datas\b|\bque\s+datas\b/;

function hasAvailabilityWord(text: string): boolean {
  return CLAIM_PATTERN.test(normalizeText(text));
}

function stayKey(stay: StayDates): string {
  return `${stay.checkIn}|${stay.checkOut}`;
}

export function decideAvailabilityGuard(input: GuardInput): GuardDecision {
  const word = hasAvailabilityWord(input.replyText);
  if (!input.quoted && !word) {
    return { action: "send" };
  }
  const named = word
    ? [...parseStays(input.replyText, input.today), ...parseStays(input.guestText, input.today)]
    : [];
  const known = new Map<string, StayDates>();
  for (const stay of [...input.requested, ...named]) {
    known.set(stayKey(stay), { checkIn: stay.checkIn, checkOut: stay.checkOut });
  }
  const checkedKeys = new Set(input.checked.map(stayKey));
  const missing = [...known.entries()]
    .filter(([key]) => !checkedKeys.has(key))
    .map(([, stay]) => stay);
  if (missing.length > 0) {
    return { action: "check", stays: missing };
  }
  if (known.size > 0 || input.checked.length > 0) {
    return { action: "send" };
  }
  const asksForDates = ASK_DATES_PATTERN.test(normalizeText(input.replyText));
  const guestAsked = hasAvailabilityWord(input.guestText) || mentionsDate(input.guestText);
  if (word && !asksForDates && (input.calendarToolRan || guestAsked)) {
    return { action: "escalate" };
  }
  return { action: "send" };
}
