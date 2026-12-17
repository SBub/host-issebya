import { isIsoDate } from "@/lib/local-date";
import type { StayDates } from "@/tenant-agent/stay-dates";

// A reply that quotes a stay or says whether dates are free is sent only when check_availability
// ran for those dates in this run (issue #141). Text matching is deliberately conservative: a claim
// needs an availability word and a date, so "free parking" or "send me your dates" never trigger it.

export type GuardDecision =
  { action: "send" } | { action: "check"; stays: StayDates[] } | { action: "escalate" };

interface GuardInput {
  checked: StayDates[];
  requested: StayDates[];
  quoted: boolean;
  replyText: string;
}

const CLAIM_PATTERN =
  /\b(?:available|unavailable|availability|vacant|booked|disponivel|disponiveis|disponibilidade|livre|livres|disponible|disponibilidad|libre|libres|frei|verfugbar)\b|\bocupad|\b(?:is|are|be|still)\s+free\b|\bfree\s+(?:from|on|for|between)\b/;

// An ISO date, or a day number next to a month name (English, Portuguese, Spanish, French,
// German; accents stripped), in either order.
const ISO_DATE_PATTERN = /\d{4}-\d{2}-\d{2}/;
const DAY_MONTH_PATTERN =
  /\b(?:[12]\d|3[01]|0?[1-9])(?:st|nd|rd|th|\.)?\s+(?:of\s|de\s)?(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|enero|febrero|marzo|mayo|junio|julio|septiembre|setiembre|octubre|noviembre|diciembre|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|januar|februar|marz|juni|juli|oktober|dezember)\b/;
const MONTH_DAY_PATTERN =
  /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|enero|febrero|marzo|mayo|junio|julio|septiembre|setiembre|octubre|noviembre|diciembre|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre|januar|februar|marz|juni|juli|oktober|dezember)\.?\s+(?:[12]\d|3[01]|0?[1-9])(?:st|nd|rd|th|\.)?(?!\d)/;

function normalize(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

function claimsAvailability(text: string): boolean {
  return CLAIM_PATTERN.test(normalize(text));
}

function mentionsDate(text: string): boolean {
  const normalized = normalize(text);
  return [ISO_DATE_PATTERN, DAY_MONTH_PATTERN, MONTH_DAY_PATTERN].some((pattern) =>
    pattern.test(normalized),
  );
}

function isoStayPairs(text: string): StayDates[] {
  const dates = (text.match(/\d{4}-\d{2}-\d{2}/g) ?? []).filter(isIsoDate);
  const stays: StayDates[] = [];
  for (let index = 0; index + 1 < dates.length; index += 1) {
    const checkIn = dates[index] as string;
    const checkOut = dates[index + 1] as string;
    if (checkIn < checkOut) {
      stays.push({ checkIn, checkOut });
    }
  }
  return stays;
}

function stayKey(stay: StayDates): string {
  return `${stay.checkIn}|${stay.checkOut}`;
}

export function decideAvailabilityGuard(input: GuardInput): GuardDecision {
  const claim = claimsAvailability(input.replyText) && mentionsDate(input.replyText);
  if (!input.quoted && !claim) {
    return { action: "send" };
  }
  const checkedKeys = new Set(input.checked.map(stayKey));
  const known = new Map<string, StayDates>();
  for (const stay of [...input.requested, ...isoStayPairs(input.replyText)]) {
    known.set(stayKey(stay), { checkIn: stay.checkIn, checkOut: stay.checkOut });
  }
  const missing = [...known.entries()]
    .filter(([key]) => !checkedKeys.has(key))
    .map(([, stay]) => stay);
  if (missing.length > 0) {
    return { action: "check", stays: missing };
  }
  if (input.checked.length > 0) {
    return { action: "send" };
  }
  return { action: "escalate" };
}
