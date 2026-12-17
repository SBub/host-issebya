import type { StayDates } from "@/tenant-agent/stay-dates";
import { addDays } from "@/lib/local-date";
import { findDates, normalizeText, parseStays } from "@/tenant-agent/stay-text";

// A stay claim is an availability word in a clause without an amenity word. Its stays come from the
// reply, get_quote and the newest of the last 10 guest messages that names one; each must have a
// definite check_availability result in this run. A stay claim is held when nothing was checked, or
// when it names a date outside every checked window.

export type GuardDecision =
  { action: "send" } | { action: "check"; stays: StayDates[] } | { action: "escalate" };

interface GuardInput {
  // Stays with a definite check_availability result in this run.
  checked: StayDates[];
  // get_quote inputs.
  requested: StayDates[];
  quoted: boolean;
  // The texts of the definite check_availability results of this run.
  checkedResults: string[];
  // Guest messages, newest first.
  guestTexts: string[];
  // YYYY-MM-DD at the property.
  today: string;
  replyText: string;
}

const CLAIM_PATTERN =
  /\b(?:available|unavailable|availability|vacant|booked|taken|reserved|disponivel|disponiveis|disponibilidade|livre|livres|reservado|reservada|reservados|reservadas|disponible|disponibilidad|libre|libres|frei|verfugbar)\b|\bocupad|\b(?:is|are|be|still|it)\s+free\b|\bfree\s+(?:from|on|for|between)\b/;

const ASK_DATES_PATTERN =
  /\b(?:tell|send|share|give|let me know)\b[^.!?]*\bdates?\b|\b(?:which|what)\s+dates\b|\b(?:diga|envie|indique|informe|partilhe)\b[^.!?]*\bdatas?\b|\bquais\s+as\s+datas\b|\bquais\s+datas\b|\bque\s+datas\b/;

// A heuristic list: extend it when a false hold shows up.
const AMENITY_PATTERN =
  /\b(?:parking|garage|check-?in|check in|check-?out|pool|piscina|sofa|cot|crib|berco|cuna|wi-?fi|internet|breakfast|pequeno-almoco|desayuno|towels|toalhas|toallas|linen|kitchen|cozinha|cocina|washing machine|dryer|bikes?|bicycles?|bbq|barbecue|terrace|balcony|garden|sauna|jacuzzi|gym|elevator|lift|luggage|transfers?|shuttle|taxi|estacionamento|estacionamiento)\b/;

const CLAUSE_SPLIT = /[.!?;\n]|\b(?:and|but|e|mas|y|pero|et|mais|und|aber)\b/;

const GUEST_HISTORY = 10;

function hasStayClaim(replyText: string): boolean {
  return normalizeText(replyText)
    .split(CLAUSE_SPLIT)
    .some((clause) => CLAIM_PATTERN.test(clause) && !AMENITY_PATTERN.test(clause));
}

function guestStays(guestTexts: string[], today: string): StayDates[] {
  for (const text of guestTexts.slice(0, GUEST_HISTORY)) {
    const stays = parseStays(text, today);
    if (stays.length > 0) return stays;
  }
  return [];
}

const ISO_DATE = /\d{4}-\d{2}-\d{2}/g;

// Inclusive [from, to] spans: each checked stay, and the span of the dates of each result text
// ("free again from" dates of a Not available result count as checked).
function checkedWindows(checked: StayDates[], results: string[]): [string, string][] {
  const windows: [string, string][] = checked.map((stay) => [stay.checkIn, stay.checkOut]);
  for (const text of results) {
    const dates = [...text.matchAll(ISO_DATE)].map((match) => match[0]).sort();
    const first = dates[0];
    const lastDate = dates.at(-1);
    if (first !== undefined && lastDate !== undefined) windows.push([first, lastDate]);
  }
  return windows;
}

function outsideWindows(replyText: string, today: string, windows: [string, string][]): boolean {
  const { dates, days } = findDates(replyText, today);
  const inside = (date: string) => windows.some(([from, to]) => date >= from && date <= to);
  if (dates.some((date) => !inside(date))) return true;
  const windowDays = new Set<number>();
  for (const [from, to] of windows) {
    for (let date = from; date <= to; date = addDays(date, 1)) {
      windowDays.add(Number(date.slice(8, 10)));
    }
  }
  return days.some((day) => !windowDays.has(day));
}

function stayKey(stay: StayDates): string {
  return `${stay.checkIn}|${stay.checkOut}`;
}

export function decideAvailabilityGuard(input: GuardInput): GuardDecision {
  const claim = hasStayClaim(input.replyText);
  if (!input.quoted && !claim) {
    return { action: "send" };
  }
  const named = claim
    ? [...parseStays(input.replyText, input.today), ...guestStays(input.guestTexts, input.today)]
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
  if (!claim) {
    return { action: "send" };
  }
  if (input.checked.length === 0) {
    return ASK_DATES_PATTERN.test(normalizeText(input.replyText))
      ? { action: "send" }
      : { action: "escalate" };
  }
  const windows = checkedWindows(input.checked, input.checkedResults);
  if (outsideWindows(input.replyText, input.today, windows)) {
    return { action: "escalate" };
  }
  return { action: "send" };
}
