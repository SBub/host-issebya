// Host-facing copy and checks for knowledge base entries of a multi-unit property (issues #130,
// #143, #149). Web-only: the agent never parses unit names out of an entry; a unit's codes reach
// only its guests because they live in that unit's own entry, and a ticked whole-property entry
// is never sent to the assistant.
// - looksLikeCodes: a run of 3+ digits outside the unit names, or a code keyword. It pre-ticks a
//   new unit entry's "Contains codes or passwords" box.
// - namedUnits: the units a body names, by full name or by a word of the name that is in no other
//   unit name, case and diacritics ignored, whole words only.
// - splitEntryUnits: a whole-property entry naming two or more units with codes, which the form
//   offers to split into one entry per unit.
// - mixedUnitCodesWarning: the property page's warning for a whole-property entry naming a unit
//   with codes.
// - unitDraftBody: the text one split draft starts with. Lines split on newlines. A line naming
//   exactly one unit and not looking like codes is a heading for the lines under it, until a blank
//   line or another line naming a unit. A line naming no unit is kept when there is no heading or
//   the heading is this unit; a line naming only this unit is kept; a line naming only other units
//   is dropped; a line naming this unit and another keeps only its sentences naming exactly this
//   unit. Empty when nothing kept names this unit, so a draft never starts with another unit's
//   code.
// - otherUnitsWarning: a unit entry whose body names another unit, shown live in the form and on
//   the property page.
// - DELETE_ORIGINAL_NOTICE: shown after a split draft saves, so the original whole-property entry
//   does not keep every code.
// The name helpers (normalize, isWordChar, nameWords) live in packages/unit-names, shared with the
// agent's other-unit secret check.

import { isWordChar, nameWords, normalize } from "unit-names";

export const MIXED_UNIT_CODES_WARNING =
  "This entry is shown to guests of every unit. Put each unit's codes in that unit's own entry.";

export const SPLIT_ENTRY_WARNING =
  "Codes for one unit belong in that unit's own entry. Split this entry so each unit's guests get only their code.";

export const DELETE_ORIGINAL_NOTICE =
  "Delete the original whole-property entry so its codes are not kept twice.";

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

function namesOnly<T extends { id: string }>(named: T[], unit: T): boolean {
  return named.length === 1 && named[0]?.id === unit.id;
}

export function unitDraftBody<T extends { id: string; name: string }>(
  body: string,
  unit: T,
  units: T[],
): string {
  const kept: string[] = [];
  let namesUnit = false;
  let heading: T | null = null;
  for (const line of body.split(/\r?\n/)) {
    const named = namedUnits(line, units);
    if (named.length === 0) {
      if (line.trim() === "") {
        heading = null;
      }
      if (heading === null || heading.id === unit.id) {
        kept.push(line);
      }
      continue;
    }
    heading = named.length === 1 && !looksLikeCodes(line, units) ? (named[0] ?? null) : null;
    if (namesOnly(named, unit)) {
      kept.push(line);
      namesUnit = true;
    } else if (named.some((candidate) => candidate.id === unit.id)) {
      const sentences = line
        .trim()
        .split(/(?<=[.!?;])\s+/u)
        .filter((sentence) => namesOnly(namedUnits(sentence, units), unit));
      if (sentences.length > 0) {
        kept.push(sentences.join(" "));
        namesUnit = true;
      }
    }
  }
  if (!namesUnit) {
    return "";
  }
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
