import { addDays, isIsoDate } from "@/lib/local-date";
import type { StayDates } from "@/tenant-agent/stay-dates";

// The stays (check-in before check-out) a guest or a reply writes in plain text: ISO pairs, ranges
// in words (English, Portuguese, Spanish, French, German), day-first numeric ranges and a date
// "for N nights". A date without a year is its next occurrence on or after today, as the prompt tells the model. A single
// date or a time is never a stay. The text is split into tokens and the forms are matched on
// tokens, so no regex is built at run time.

export function normalizeText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\u2013/g, "-");
}

const MONTHS: Record<string, number> = {
  january: 1,
  jan: 1,
  janeiro: 1,
  enero: 1,
  janvier: 1,
  januar: 1,
  february: 2,
  feb: 2,
  fevereiro: 2,
  febrero: 2,
  fevrier: 2,
  februar: 2,
  march: 3,
  mar: 3,
  marco: 3,
  marzo: 3,
  mars: 3,
  marz: 3,
  april: 4,
  apr: 4,
  abril: 4,
  avril: 4,
  may: 5,
  maio: 5,
  mayo: 5,
  mai: 5,
  june: 6,
  jun: 6,
  junho: 6,
  junio: 6,
  juin: 6,
  juni: 6,
  july: 7,
  jul: 7,
  julho: 7,
  julio: 7,
  juillet: 7,
  juli: 7,
  august: 8,
  aug: 8,
  agosto: 8,
  aout: 8,
  september: 9,
  sep: 9,
  sept: 9,
  setembro: 9,
  septiembre: 9,
  setiembre: 9,
  septembre: 9,
  october: 10,
  oct: 10,
  outubro: 10,
  octubre: 10,
  octobre: 10,
  oktober: 10,
  november: 11,
  nov: 11,
  novembro: 11,
  noviembre: 11,
  novembre: 11,
  december: 12,
  dec: 12,
  dezembro: 12,
  diciembre: 12,
  decembre: 12,
  dezember: 12,
};

const SEPARATORS = new Set(["to", "until", "till", "through", "a", "ate", "al", "au", "bis"]);
const BETWEEN_WORDS = new Set(["between", "entre", "zwischen"]);
const BETWEEN_SEPARATORS = new Set(["and", "e", "y", "et", "und"]);
const OF_WORDS = new Set(["of", "de"]);
const ARTICLES = new Set(["the"]);
const FOR_WORDS = new Set(["for", "por", "pour", "fur"]);
const NIGHT_WORDS = new Set([
  "night",
  "nights",
  "noite",
  "noites",
  "noche",
  "noches",
  "nuit",
  "nuits",
  "nacht",
  "nachte",
]);

type TokenKind = "iso" | "numeric" | "number" | "word" | "other";

interface Token {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
}

const TOKEN_PATTERN =
  /(\d{4}-\d{2}-\d{2})|(\d{1,2}\/\d{1,2}\/\d{4}|\d{1,2}\/\d{1,2}|\d{1,2}\.\d{1,2}\.\d{4})|(\d+(?:st|nd|rd|th)?\.?)|(\p{L}+)|\S/gu;

function tokenize(normalized: string): Token[] {
  const tokens: Token[] = [];
  for (const match of normalized.matchAll(TOKEN_PATTERN)) {
    const kinds: TokenKind[] = ["iso", "numeric", "number", "word"];
    const group = kinds.findIndex((_, index) => match[index + 1] !== undefined);
    const start = match.index;
    tokens.push({
      kind: group === -1 ? "other" : (kinds[group] as TokenKind),
      text: match[0],
      start,
      end: start + match[0].length,
    });
  }
  return tokens;
}

// A day number stands alone: never part of a time ("15:00"), a decimal or a longer number.
function standsAlone(normalized: string, token: Token): boolean {
  const before = normalized.charAt(token.start - 1);
  const after = normalized.charAt(token.end);
  return !/[\d:.,/]/.test(before) && !/[\d:]/.test(after);
}

interface PartialDate {
  day: number;
  month?: number;
  year?: number;
}

interface Cursor {
  tokens: Token[];
  normalized: string;
}

function dayAt(cursor: Cursor, index: number): number | null {
  const token = cursor.tokens[index];
  if (token?.kind !== "number" || !standsAlone(cursor.normalized, token)) {
    return null;
  }
  const digits = /^\d+/.exec(token.text)?.[0] ?? "";
  const day = Number(digits);
  return digits.length <= 2 && day >= 1 && day <= 31 ? day : null;
}

function monthAt(cursor: Cursor, index: number): number | null {
  const token = cursor.tokens[index];
  return token?.kind === "word" ? (MONTHS[token.text] ?? null) : null;
}

function wordAt(cursor: Cursor, index: number): string | null {
  const token = cursor.tokens[index];
  return token?.kind === "word" ? token.text : null;
}

function isPunct(cursor: Cursor, index: number, value: string): boolean {
  const token = cursor.tokens[index];
  return token?.kind === "other" && token.text === value;
}

// Optional ", " or "de" before a four-digit year. Returns the year and the index after it.
function yearAt(cursor: Cursor, index: number): { year: number; next: number } | null {
  let at = index;
  if (isPunct(cursor, at, ".")) at += 1;
  if (isPunct(cursor, at, ",")) at += 1;
  if (wordAt(cursor, at) === "de") at += 1;
  const token = cursor.tokens[at];
  if (token?.kind === "number" && /^\d{4}$/.test(token.text)) {
    return { year: Number(token.text), next: at + 1 };
  }
  return null;
}

function separatorAt(cursor: Cursor, index: number, between: boolean): number | null {
  if (isPunct(cursor, index, "-")) return index + 1;
  const word = wordAt(cursor, index);
  if (word === null) return null;
  if (SEPARATORS.has(word) || (between && BETWEEN_SEPARATORS.has(word))) return index + 1;
  return null;
}

// "of February", "de fevereiro" or "February": the month and the index after it.
function ofMonthAt(cursor: Cursor, index: number): { month: number; next: number } | null {
  const at = OF_WORDS.has(wordAt(cursor, index) ?? "") ? index + 1 : index;
  const month = monthAt(cursor, at);
  return month === null ? null : { month, next: at + 1 };
}

function numericAt(cursor: Cursor, index: number): PartialDate | null {
  const token = cursor.tokens[index];
  if (token?.kind !== "numeric" || !standsAlone(cursor.normalized, token)) {
    return null;
  }
  const [day, month, year] = token.text.split(/[/.]/).map(Number) as [number, number, number?];
  return { day, month, year };
}

interface RangeMatch {
  from: PartialDate;
  to: PartialDate;
  next: number;
}

// D1 [of MONTH1 [YEAR1]] SEP D2 [of] MONTH2 [YEAR2]
function dayFirstAt(cursor: Cursor, index: number, between: boolean): RangeMatch | null {
  const day1 = dayAt(cursor, index);
  if (day1 === null) return null;
  let at = index + 1;
  const from: PartialDate = { day: day1 };
  const month1 = ofMonthAt(cursor, at);
  if (month1) {
    from.month = month1.month;
    at = month1.next;
    const year1 = yearAt(cursor, at);
    if (year1) {
      from.year = year1.year;
      at = year1.next;
    }
  }
  let afterSep = separatorAt(cursor, at, between);
  if (afterSep === null) return null;
  if (ARTICLES.has(wordAt(cursor, afterSep) ?? "")) afterSep += 1;
  const day2 = dayAt(cursor, afterSep);
  if (day2 === null) return null;
  const month2 = ofMonthAt(cursor, afterSep + 1);
  if (!month2) return null;
  const to: PartialDate = { day: day2, month: month2.month };
  at = month2.next;
  const year2 = yearAt(cursor, at);
  if (year2) {
    to.year = year2.year;
    at = year2.next;
  }
  from.month ??= to.month;
  return { from, to, next: at };
}

// MONTH1 D1 [YEAR1] SEP [MONTH2] D2 [YEAR2]
function monthFirstAt(cursor: Cursor, index: number, between: boolean): RangeMatch | null {
  const month1 = monthAt(cursor, index);
  if (month1 === null) return null;
  let at = isPunct(cursor, index + 1, ".") ? index + 2 : index + 1;
  const day1 = dayAt(cursor, at);
  if (day1 === null) return null;
  const from: PartialDate = { day: day1, month: month1 };
  at += 1;
  const year1 = yearAt(cursor, at);
  if (year1) {
    from.year = year1.year;
    at = year1.next;
  }
  const afterSep = separatorAt(cursor, at, between);
  if (afterSep === null) return null;
  at = afterSep;
  const month2 = monthAt(cursor, at);
  if (month2 !== null) {
    at = isPunct(cursor, at + 1, ".") ? at + 2 : at + 1;
  }
  const day2 = dayAt(cursor, at);
  if (day2 === null) return null;
  const to: PartialDate = { day: day2, month: month2 ?? month1 };
  at += 1;
  const year2 = yearAt(cursor, at);
  if (year2) {
    to.year = year2.year;
    at = year2.next;
  }
  return { from, to, next: at };
}

// D1 SEP D2/M2[/Y2] or D1/M1[/Y1] SEP D2/M2[/Y2]
function numericRangeAt(cursor: Cursor, index: number, between: boolean): RangeMatch | null {
  const day1 = dayAt(cursor, index);
  const from: PartialDate | null = day1 === null ? numericAt(cursor, index) : { day: day1 };
  if (from === null) return null;
  const afterSep = separatorAt(cursor, index + 1, between);
  if (afterSep === null) return null;
  const to = numericAt(cursor, afterSep);
  if (to === null) return null;
  from.month ??= to.month;
  return { from, to, next: afterSep + 1 };
}

// D [of] MONTH [YEAR] or MONTH [.] D [YEAR]. English "may" is never read as a month here.
function singleDateAt(cursor: Cursor, index: number): { date: PartialDate; next: number } | null {
  const day = dayAt(cursor, index);
  if (day !== null) {
    const month = ofMonthAt(cursor, index + 1);
    if (!month || wordAt(cursor, month.next - 1) === "may") return null;
    const year = yearAt(cursor, month.next);
    return {
      date: { day, month: month.month, year: year?.year },
      next: year ? year.next : month.next,
    };
  }
  const month = monthAt(cursor, index);
  if (month === null || wordAt(cursor, index) === "may") return null;
  const at = isPunct(cursor, index + 1, ".") ? index + 2 : index + 1;
  const dayAfter = dayAt(cursor, at);
  if (dayAfter === null) return null;
  const year = yearAt(cursor, at + 1);
  return { date: { day: dayAfter, month, year: year?.year }, next: year ? year.next : at + 1 };
}

// DATE [,] for N nights
function nightsAt(
  cursor: Cursor,
  index: number,
  today: string,
): { stay: StayDates; next: number } | null {
  const single = singleDateAt(cursor, index);
  if (!single) return null;
  let at = single.next;
  if (isPunct(cursor, at, ",")) at += 1;
  if (!FOR_WORDS.has(wordAt(cursor, at) ?? "")) return null;
  const token = cursor.tokens[at + 1];
  if (
    token?.kind !== "number" ||
    !/^\d+$/.test(token.text) ||
    !standsAlone(cursor.normalized, token)
  ) {
    return null;
  }
  const nights = Number(token.text);
  if (nights < 1 || nights > 365) return null;
  if (!NIGHT_WORDS.has(wordAt(cursor, at + 2) ?? "")) return null;
  const checkIn = resolveDate(single.date, today);
  if (checkIn === null) return null;
  return { stay: { checkIn, checkOut: addDays(checkIn, nights) }, next: at + 3 };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function isoOf(year: number, month: number, day: number): string {
  return `${year}-${pad(month)}-${pad(day)}`;
}

// The year given, or the next occurrence on or after today.
function resolveDate(date: PartialDate, today: string): string | null {
  if (date.month === undefined) return null;
  let year = date.year;
  if (year === undefined) {
    const thisYear = Number(today.slice(0, 4));
    year = isoOf(thisYear, date.month, date.day) < today ? thisYear + 1 : thisYear;
  }
  const iso = isoOf(year, date.month, date.day);
  return isIsoDate(iso) ? iso : null;
}

function resolveStay(from: PartialDate, to: PartialDate, today: string): StayDates | null {
  if (from.month === undefined || to.month === undefined) return null;
  const fromMonth = from.month;
  const toMonth = to.month;
  let fromYear = from.year;
  let toYear = to.year;
  if (fromYear === undefined && toYear !== undefined) {
    fromYear = toYear;
    if (isoOf(fromYear, fromMonth, from.day) >= isoOf(toYear, toMonth, to.day)) {
      fromYear -= 1;
    }
  }
  if (fromYear === undefined) {
    const thisYear = Number(today.slice(0, 4));
    fromYear = isoOf(thisYear, fromMonth, from.day) < today ? thisYear + 1 : thisYear;
  }
  if (toYear === undefined) {
    toYear = fromYear;
    if (isoOf(toYear, toMonth, to.day) <= isoOf(fromYear, fromMonth, from.day)) {
      toYear += 1;
    }
  }
  const checkIn = isoOf(fromYear, fromMonth, from.day);
  const checkOut = isoOf(toYear, toMonth, to.day);
  if (!isIsoDate(checkIn) || !isIsoDate(checkOut) || checkOut <= checkIn) return null;
  return { checkIn, checkOut };
}

export function parseStays(text: string, today: string): StayDates[] {
  const normalized = normalizeText(text);
  const tokens = tokenize(normalized);
  const cursor: Cursor = { tokens, normalized };
  const found: { position: number; stay: StayDates }[] = [];

  const isoDates = tokens.filter((token) => token.kind === "iso" && isIsoDate(token.text));
  for (let index = 0; index + 1 < isoDates.length; index += 1) {
    const checkIn = (isoDates[index] as Token).text;
    const checkOut = (isoDates[index + 1] as Token).text;
    if (checkIn < checkOut) {
      found.push({ position: (isoDates[index] as Token).start, stay: { checkIn, checkOut } });
    }
  }

  let index = 0;
  while (index < tokens.length) {
    const between = BETWEEN_WORDS.has(wordAt(cursor, index - 1) ?? "");
    const match =
      dayFirstAt(cursor, index, between) ??
      monthFirstAt(cursor, index, between) ??
      numericRangeAt(cursor, index, between);
    const stay = match ? resolveStay(match.from, match.to, today) : null;
    const nights = match && stay ? null : nightsAt(cursor, index, today);
    if (match && stay) {
      found.push({ position: (tokens[index] as Token).start, stay });
      index = match.next;
    } else if (nights) {
      found.push({ position: (tokens[index] as Token).start, stay: nights.stay });
      index = nights.next;
    } else {
      index += 1;
    }
  }

  const seen = new Set<string>();
  const stays: StayDates[] = [];
  for (const { stay } of found.sort((a, b) => a.position - b.position)) {
    const key = `${stay.checkIn}|${stay.checkOut}`;
    if (!seen.has(key)) {
      seen.add(key);
      stays.push(stay);
    }
  }
  return stays;
}

function isRangeWord(word: string | null): boolean {
  return word !== null && (SEPARATORS.has(word) || BETWEEN_SEPARATORS.has(word));
}

// The single dates a text names (resolved), and its day-only ordinals ("the 8th until the 14th"):
// an ordinal at the end, before punctuation, or next to a range word ("the 1st floor" is none).
// Day numbers of a range without their own month are neither. English "may" is not a month here.
export function findDates(text: string, today: string): { dates: string[]; days: number[] } {
  const normalized = normalizeText(text);
  const tokens = tokenize(normalized);
  const cursor: Cursor = { tokens, normalized };
  const dates: string[] = [];
  const days: number[] = [];
  const push = (date: PartialDate | null) => {
    const iso = date ? resolveDate(date, today) : null;
    if (iso !== null) dates.push(iso);
  };
  for (const [index, token] of tokens.entries()) {
    if (token.kind === "iso") {
      if (isIsoDate(token.text)) dates.push(token.text);
      continue;
    }
    if (token.kind === "numeric") {
      push(numericAt(cursor, index));
      continue;
    }
    const single = singleDateAt(cursor, index);
    if (single) {
      push(single.date);
      continue;
    }
    const day = dayAt(cursor, index);
    if (day === null || !/^\d+(?:st|nd|rd|th)\.?$/.test(token.text)) continue;
    if (ofMonthAt(cursor, index + 1)) continue;
    const next = tokens[index + 1];
    const before = ARTICLES.has(wordAt(cursor, index - 1) ?? "") ? index - 2 : index - 1;
    if (
      next === undefined ||
      next.kind !== "word" ||
      isRangeWord(wordAt(cursor, index + 1)) ||
      isRangeWord(wordAt(cursor, before))
    ) {
      days.push(day);
    }
  }
  return { dates, days };
}
