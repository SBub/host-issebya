// Host-facing copy and checks for knowledge base entries of a multi-unit property (issues #130,
// #143, #149). Web-only: the agent never parses unit names out of an entry; a unit's codes reach
// only its guests because they live in that unit's own entry, and a ticked whole-property entry
// is never sent to the assistant.
// - looksLikeCodes: a run of 3+ digits outside the unit names, or a code keyword (code, password,
//   PIN, key box, and the Wi-Fi and network words: wi-fi, wifi, network, rede; issue #185). It
//   pre-ticks a new unit entry's "Contains codes or passwords" box.
// - namedUnits: the units a body names, by full name or by a word of the name that is in no other
//   unit name, case and diacritics ignored, whole words only.
// - splitEntryUnits: a whole-property entry naming two or more units with codes, which the form
//   offers to split into one entry per unit.
// - mixedUnitCodesWarning: the property page's warning for a whole-property entry naming a unit
//   with codes.
// - unitDraftBody: the text one split draft starts with, never a guess (issues #175, #180). Lines
//   split on newlines; a line containing two or more full unit names is split into sentences. A
//   code-like line or sentence (looksLikeCodes) is never copied into any draft: the host adds each
//   code to its unit's entry. A non-code line or sentence goes into a draft only when it contains
//   that unit's full name and no other unit's full name; a distinctive word alone never counts.
//   Empty when nothing is copied for this unit.
// - droppedLines: every line or sentence the split copies into no draft, listed for the host under
//   DROPPED_LINES_NOTICE so shared lines stay in the original entry.
// - otherUnitsWarning: a unit entry whose body names another unit, shown live in the form and on
//   the property page.
// - DELETE_ORIGINAL_NOTICE: shown once at least one split draft is saved and no unsaved draft is
//   left (a discarded draft does not count), so the original whole-property entry does not keep
//   every code.
// - codeLines: every code-like line or sentence of a body, split the same way as droppedLines.
// - linesMissingFrom: the lines found in none of the given bodies (case, diacritics and spacing
//   ignored). Before deleting the original after a split, the form lists the original's code
//   lines missing from every saved unit entry under UNSAVED_CODES_NOTICE and asks
//   DELETE_ANYWAY_QUESTION, so the only copy of a code is never deleted in one click (issue #185).
// - wholePropertyCodesWarning: the inbox FAQ answer that looks like codes, set to the whole
//   property and not ticked, is shown to guests of every unit.
// The name helpers (normalize, isWordChar, nameWords) live in packages/unit-names, shared with the
// agent's other-unit secret check.

import { isWordChar, nameWords, normalize } from "unit-names";

export const MIXED_UNIT_CODES_WARNING =
  "This entry is shown to guests of every unit. Put each unit's codes in that unit's own entry.";

export const SPLIT_ENTRY_WARNING =
  "Codes for one unit belong in that unit's own entry. Split this entry so each unit's guests get only their code.";

export const DELETE_ORIGINAL_NOTICE =
  "Delete the original whole-property entry so its codes are not kept twice.";

export const DROPPED_LINES_NOTICE =
  "These lines were not copied. Codes are never copied automatically: add each code to its unit's entry yourself. Keep shared lines in the original whole-property entry, unticked:";

export const UNSAVED_CODES_NOTICE = "These lines are in no unit entry yet:";

export const DELETE_ANYWAY_QUESTION = "Delete the original anyway?";

export function wholePropertyCodesWarning(unitName: string): string {
  return `This answer is shown to guests of every unit. Keep it on ${unitName} if the code is only for that unit.`;
}

// The "secret" checkbox of a knowledge base entry (the KB form and the inbox's save-to-KB part).
export const SECRET_CHECKBOX_LABEL = "Contains codes or passwords";
export const SECRET_CHECKBOX_HINT =
  "Only this unit's guests get it. A whole-property entry with this ticked is never sent.";

export const TICKED_SHARED_NOTICE =
  "A ticked whole-property entry is never sent to guests. The assistant will ask you instead.";

const CODE_KEYWORDS = [
  "code",
  "password",
  "passcode",
  "pin",
  "key box",
  "keybox",
  "senha",
  "codigo",
  "wi-fi",
  "wifi",
  "network",
  "rede",
];

function hasWholeWord(text: string, word: string): boolean {
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    const before = [...text.slice(0, at)].at(-1);
    const after = [...text.slice(at + word.length)][0];
    if (!isWordChar(before) && !isWordChar(after)) {
      return true;
    }
  }
  return false;
}

export function looksLikeCodes(body: string, units: { id: string; name: string }[]): boolean {
  const text = normalize(body);
  const unitNameWords = new Set(units.flatMap((unit) => nameWords(unit.name)));
  const digitRun = (text.match(/[\p{L}\p{N}]+/gu) ?? []).some(
    (token) => /\p{N}{3,}/u.test(token) && !unitNameWords.has(token),
  );
  return digitRun || CODE_KEYWORDS.some((word) => hasWholeWord(text, word));
}

export function namedUnits<T extends { id: string; name: string }>(body: string, units: T[]): T[] {
  const text = normalize(body);
  const words = new Map(units.map((unit) => [unit.id, new Set(nameWords(unit.name))]));
  return units.filter((unit) => {
    const own = words.get(unit.id) ?? new Set<string>();
    const distinctive = [...own].filter(
      (word) =>
        word.length >= 2 &&
        units.every((other) => other.id === unit.id || !words.get(other.id)?.has(word)),
    );
    return [normalize(unit.name).trim(), ...distinctive].some(
      (mention) => mention.length > 0 && hasWholeWord(text, mention),
    );
  });
}

interface EntryDraft<T> {
  body: string;
  appliesTo: string;
  units: T[];
}

export function splitEntryUnits<T extends { id: string; name: string }>({
  body,
  appliesTo,
  units,
}: EntryDraft<T>): T[] {
  if (appliesTo !== "" || units.length < 2) {
    return [];
  }
  const named = namedUnits(body, units);
  return named.length >= 2 && looksLikeCodes(body, units) ? named : [];
}

export function mixedUnitCodesWarning({
  body,
  appliesTo,
  units,
}: EntryDraft<{ id: string; name: string }>): string | null {
  if (appliesTo !== "" || units.length < 2 || namedUnits(body, units).length === 0) {
    return null;
  }
  return looksLikeCodes(body, units) ? MIXED_UNIT_CODES_WARNING : null;
}

export function otherUnitsWarning({
  body,
  appliesTo,
  units,
}: EntryDraft<{ id: string; name: string }>): string | null {
  const unit = units.find((candidate) => candidate.id === appliesTo);
  if (appliesTo === "" || unit === undefined) {
    return null;
  }
  const others = namedUnits(body, units).filter((named) => named.id !== appliesTo);
  if (others.length === 0) {
    return null;
  }
  return `This entry is only for ${unit.name}, but it mentions ${others.map((other) => other.name).join(", ")}. Remove other units' codes.`;
}

interface LinePart<T> {
  owner: T | null;
  text: string;
}

interface AssignedLine<T> {
  blank: boolean;
  parts: LinePart<T>[];
}

// The units whose full normalized name the text contains as whole words; no distinctive words.
function fullNameUnits<T extends { id: string; name: string }>(text: string, units: T[]): T[] {
  const normalized = normalize(text);
  return units.filter((unit) => {
    const name = normalize(unit.name).trim();
    return name.length > 0 && hasWholeWord(normalized, name);
  });
}

// A part's owner: the single unit whose full name it contains, and never for code-like text.
function ownerOf<T extends { id: string; name: string }>(text: string, units: T[]): T | null {
  if (looksLikeCodes(text, units)) {
    return null;
  }
  const named = fullNameUnits(text, units);
  return named.length === 1 ? (named[0] ?? null) : null;
}

// Gives every line, or every sentence of a line containing two or more full unit names, its owner
// unit or null.
function assignParts<T extends { id: string; name: string }>(
  body: string,
  units: T[],
): AssignedLine<T>[] {
  return body.split(/\r?\n/).map((line) => {
    if (line.trim() === "") {
      return { blank: true, parts: [] };
    }
    if (fullNameUnits(line, units).length >= 2) {
      return {
        blank: false,
        parts: line
          .trim()
          .split(/(?<=[.!?;])\s+/u)
          .map((sentence) => ({ owner: ownerOf(sentence, units), text: sentence })),
      };
    }
    return { blank: false, parts: [{ owner: ownerOf(line, units), text: line }] };
  });
}

export function unitDraftBody<T extends { id: string; name: string }>(
  body: string,
  unit: T,
  units: T[],
): string {
  const kept: string[] = [];
  let ownsAny = false;
  for (const line of assignParts(body, units)) {
    if (line.blank) {
      kept.push("");
      continue;
    }
    const owned = line.parts.filter((part) => part.owner?.id === unit.id).map((part) => part.text);
    if (owned.length === 0) {
      continue;
    }
    kept.push(owned.join(" "));
    ownsAny = true;
  }
  if (!ownsAny) {
    return "";
  }
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function droppedLines<T extends { id: string; name: string }>(
  body: string,
  units: T[],
): string[] {
  return assignParts(body, units)
    .flatMap((line) => line.parts)
    .filter((part) => part.owner === null && part.text.trim() !== "")
    .map((part) => part.text.trim());
}

export function codeLines<T extends { id: string; name: string }>(
  body: string,
  units: T[],
): string[] {
  return assignParts(body, units)
    .flatMap((line) => line.parts)
    .map((part) => part.text.trim())
    .filter((text) => text !== "" && looksLikeCodes(text, units));
}

function comparable(text: string): string {
  return normalize(text).replace(/\s+/g, " ").trim();
}

export function linesMissingFrom(lines: string[], bodies: string[]): string[] {
  const haystacks = bodies.map(comparable);
  const missing: string[] = [];
  for (const line of lines) {
    const needle = comparable(line);
    if (!missing.includes(line) && !haystacks.some((haystack) => haystack.includes(needle))) {
      missing.push(line);
    }
  }
  return missing;
}
