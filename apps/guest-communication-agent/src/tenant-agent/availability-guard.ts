import { addDays } from "@/lib/local-date";
import { AVAILABLE_PREFIX, NOT_AVAILABLE_PREFIX } from "@/tenant-agent/availability-tool";
import type { StayDates } from "@/tenant-agent/stay-dates";
import { findDates, normalizeText, parseStays } from "@/tenant-agent/stay-text";

// A stay claim is an availability word in a clause without an amenity word, once the phrases that
// are not about a stay (the guest's own booking, a person or service being available, a free
// policy) are removed. Its stays come from the reply, get_quote and, only when the reply names no
// date of its own, the newest of the last 10 guest messages that names one; each must have a
// definite check_availability result in this run. With nothing checked, a stay claim is held only
// when the conversation is about a stay: a calendar tool ran, or one of the last 10 guest messages
// names a date, a stay word or an availability word. A stay claim naming a date outside every
// checked window is held, and a positive one ("is available") is held unless the calendar answered
// "Available:" for what it names.

export type GuardDecision =
  { action: "send" } | { action: "check"; stays: StayDates[] } | { action: "escalate" };

interface GuardInput {
  // Stays with a definite check_availability result in this run.
  checked: StayDates[];
  // get_quote inputs.
  requested: StayDates[];
  quoted: boolean;
  // A check_availability or get_quote call ran in this run, whatever its result.
  calendarCalled: boolean;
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

// Phrases that are not stay claims, removed before CLAIM_PATTERN is tested, on a clause whose
// whitespace is collapsed to single spaces. A heuristic list: extend it when a false hold shows up.
const NOT_CLAIM_PATTERN =
  /\b(?:once )?you(?:'ve|’ve| have| had)? (?:already )?(?:booked|reserved)\b|\byour (?:booking|reservation)\b|\b(?:the )?(?:host|owner|staff|reception|team|we|i) (?:is|are|am|will be|'m|’m|'re|’re) (?:(?:always|also|usually|happy|still) )?(?:available|free|disponivel|disponiveis)\b|\b(?:available|disponivel|disponible) (?:by|via|on|through|over) (?:the )?(?:phone|telephone|email|e-mail|whatsapp|chat|messages?|sms)\b|\b(?:available|disponivel|disponible) (?:on request|upon request|mediante pedido|sob pedido|a pedido)\b|\bdisponivel (?:por|pelo|pela|via) (?:telefone|email|e-mail|whatsapp|mensagem)\b|\bfree of charge\b|\bfor free\b|\bfree (?:cancellation|wi-?fi|parking)\b|\b(?:cancellation|cancelamento|cancelacion|refunds?|reembolso|changes?) (?:is|are|e|es) (?:(?:always|completely|totally) )?(?:free|livre|gratis|gratuito|gratuita)\b/g;

const CLAUSE_SPLIT = /[.!?;\n]|\b(?:and|but|e|mas|y|pero|et|mais|und|aber)\b/;

const SEGMENT_SPLIT = /[!?;\n]|(?<!\d)\.(?=\s|$)|\b(?:but|mas|pero|mais|aber)\b/;

const POSITIVE_PATTERN =
  /\b(?:available|vacant|disponivel|disponiveis|livre|livres|disponible|libre|libres|frei|verfugbar)\b|\b(?:is|are|be|still|it)\s+free\b|\bfree\s+(?:from|on|for|between)\b/;

// "not available" or "not yet available".
const NEGATED_POSITIVE =
  /(?:\b(?:not|no|nao|nicht|never|nunca)|n['’]t)\s+(?:available|vacant|disponivel|disponiveis|livre|livres|disponible|libre|libres|frei|verfugbar|free)\b|(?:\b(?:not|no|nao|nicht|never|nunca)|n['’]t)\s+\S+\s+(?:available|vacant|disponivel|disponiveis|livre|livres|disponible|libre|libres|frei|verfugbar|free)\b/;

const STAY_WORD_PATTERN =
  /\b(?:weekend|nights?|stay|book|booking|come|arrive|check[- ]?in|fim de semana|noites?|ficar|reservar)\b/;

const GUEST_HISTORY = 10;

function claimClauses(text: string): string[] {
  return normalizeText(text)
    .split(CLAUSE_SPLIT)
    .map((clause) => clause.replace(/\s+/g, " ").replace(NOT_CLAIM_PATTERN, " "))
    .filter((clause) => CLAIM_PATTERN.test(clause) && !AMENITY_PATTERN.test(clause));
}

function hasStayClaim(replyText: string): boolean {
  return claimClauses(replyText).length > 0;
}

function namesDates(text: string, today: string): boolean {
  if (parseStays(text, today).length > 0) return true;
  const { dates, days } = findDates(text, today);
  return dates.length > 0 || days.length > 0;
}

function aboutStay(input: GuardInput): boolean {
  if (input.calendarCalled) return true;
  return input.guestTexts.slice(0, GUEST_HISTORY).some((text) => {
    const normalized = normalizeText(text);
    return (
      namesDates(text, input.today) ||
      STAY_WORD_PATTERN.test(normalized) ||
      CLAIM_PATTERN.test(normalized)
    );
  });
}

function guestStays(guestTexts: string[], today: string): StayDates[] {
  for (const text of guestTexts.slice(0, GUEST_HISTORY)) {
    const stays = parseStays(text, today);
    if (stays.length > 0) return stays;
  }
  return [];
}

const ISO_DATE = /\d{4}-\d{2}-\d{2}/g;
const FREE_AGAIN = /free again from (\d{4}-\d{2}-\d{2})/g;

type Window = [string, string];

function isoSpan(text: string): Window | null {
  const dates = [...text.matchAll(ISO_DATE)].map((match) => match[0]).sort();
  const first = dates[0];
  const lastDate = dates.at(-1);
  return first !== undefined && lastDate !== undefined ? [first, lastDate] : null;
}

// Inclusive [from, to] spans: each checked stay, and the span of the dates of each result text.
function allWindows(checked: StayDates[], results: string[]): Window[] {
  const windows: Window[] = checked.map((stay) => [stay.checkIn, stay.checkOut]);
  for (const text of results) {
    const span = isoSpan(text);
    if (span) windows.push(span);
  }
  return windows;
}

// Only what the calendar said is free: an "Available:" stay, and each "free again from" day.
function positiveWindows(results: string[]): Window[] {
  const windows: Window[] = [];
  for (const text of results) {
    if (text.startsWith(AVAILABLE_PREFIX)) {
      const span = isoSpan(text);
      if (span) windows.push(span);
    } else if (text.startsWith(NOT_AVAILABLE_PREFIX)) {
      for (const match of text.matchAll(FREE_AGAIN)) {
        const date = match[1] as string;
        windows.push([date, date]);
      }
    }
  }
  return windows;
}

function insideWindow(date: string, windows: Window[]): boolean {
  return windows.some(([from, to]) => date >= from && date <= to);
}

// Day-only ordinals ("the 8th until the 14th") must all fall in one month of one window.
function daysInOneMonth(days: number[], windows: Window[]): boolean {
  if (days.length === 0) return true;
  return windows.some(([from, to]) => {
    const months = new Set<string>();
    for (let date = from; date <= to; date = addDays(date, 1)) {
      months.add(date.slice(0, 7));
    }
    return [...months].some((month) =>
      days.every((day) => {
        const date = `${month}-${String(day).padStart(2, "0")}`;
        return date >= from && date <= to;
      }),
    );
  });
}

function outsideWindows(replyText: string, today: string, windows: Window[]): boolean {
  const { dates, days } = findDates(replyText, today);
  if (dates.some((date) => !insideWindow(date, windows))) return true;
  return !daysInOneMonth(days, windows);
}

function positiveSegments(replyText: string): string[] {
  return normalizeText(replyText)
    .split(SEGMENT_SPLIT)
    .filter((segment) =>
      claimClauses(segment).some(
        (clause) => POSITIVE_PATTERN.test(clause) && !NEGATED_POSITIVE.test(clause),
      ),
    );
}

function positiveOutside(
  segment: string,
  today: string,
  windows: Window[],
  anyAvailable: boolean,
): boolean {
  const stays = parseStays(segment, today);
  const stayInside = (stay: StayDates) =>
    windows.some(([from, to]) => stay.checkIn >= from && stay.checkOut <= to);
  if (stays.some((stay) => !stayInside(stay))) return true;
  const { dates, days } = findDates(segment, today);
  if (dates.some((date) => !insideWindow(date, windows))) return true;
  if (!daysInOneMonth(days, windows)) return true;
  return stays.length === 0 && dates.length === 0 && days.length === 0 && !anyAvailable;
}

function stayKey(stay: StayDates): string {
  return `${stay.checkIn}|${stay.checkOut}`;
}

export function decideAvailabilityGuard(input: GuardInput): GuardDecision {
  const claim = hasStayClaim(input.replyText);
  if (!input.quoted && !claim) {
    return { action: "send" };
  }
  const ownStays = parseStays(input.replyText, input.today);
  const named = claim
    ? [
        ...ownStays,
        ...(namesDates(input.replyText, input.today)
          ? []
          : guestStays(input.guestTexts, input.today)),
      ]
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
    if (!aboutStay(input)) {
      return { action: "send" };
    }
    return ASK_DATES_PATTERN.test(normalizeText(input.replyText))
      ? { action: "send" }
      : { action: "escalate" };
  }
  if (
    outsideWindows(input.replyText, input.today, allWindows(input.checked, input.checkedResults))
  ) {
    return { action: "escalate" };
  }
  const positive = positiveWindows(input.checkedResults);
  const anyAvailable = input.checkedResults.some((text) => text.startsWith(AVAILABLE_PREFIX));
  if (
    positiveSegments(input.replyText).some((segment) =>
      positiveOutside(segment, input.today, positive, anyAvailable),
    )
  ) {
    return { action: "escalate" };
  }
  return { action: "send" };
}

interface RegenerateInput {
  replyText: string;
  today: string;
  requested: StayDates[];
  // The stays the guard checked, each with its result at the same index.
  stays: StayDates[];
  results: string[];
}

// False when a re-check says "Not available:" for a stay nobody asked a quote for and the reply
// made no claim about: regenerating would tell the guest dates are taken that the reply never
// talked about.
export function mayRegenerate(input: RegenerateInput): boolean {
  const requestedKeys = new Set(input.requested.map(stayKey));
  const claim = hasStayClaim(input.replyText);
  const datesNamed = namesDates(input.replyText, input.today);
  const ownKeys = new Set(parseStays(input.replyText, input.today).map(stayKey));
  return !input.stays.some((stay, index) => {
    const result = input.results[index] ?? "";
    if (!result.startsWith(NOT_AVAILABLE_PREFIX)) return false;
    if (requestedKeys.has(stayKey(stay))) return false;
    return !claim || (datesNamed && !ownKeys.has(stayKey(stay)));
  });
}
