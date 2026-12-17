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
// - unitDraftBody: the text one split draft starts with, never a guess (issue #175). Lines split
//   on newlines. A line naming exactly one unit goes into that unit's draft; a line naming two or
//   more units is split into sentences, and each sentence naming exactly one unit goes into that
//   unit's draft. A line naming no unit goes into a draft only when it directly follows, in the same
//   paragraph, a line kept for that unit and does not look like codes; a code-like line naming no
//   unit is never copied, and a blank or dropped line ends the run. Empty when nothing kept names
//   this unit, so a draft never starts with another unit's code.
// - droppedLines: every line or sentence the split copies into no draft, listed for the host under
//   DROPPED_LINES_NOTICE and DROPPED_LINES_LIST_LABEL so shared lines stay in the original entry.
// - otherUnitsWarning: a unit entry whose body names another unit, shown live in the form and on
//   the property page.
// - DELETE_ORIGINAL_NOTICE: shown once every split draft has saved, so the original whole-property
//   entry does not keep every code.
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
  "Some lines with codes did not name a unit and were not copied. Add them to the right unit's entry.";

export const DROPPED_LINES_LIST_LABEL =
  "Not copied into any unit entry. Keep shared lines in the original whole-property entry, unticked:";

export function wholePropertyCodesWarning(unitName: string): string {
  return `This answer is shown to guests of every unit. Keep it on ${unitName} if the code is only for that unit.`;
}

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

interface LinePart<T> {
  owner: T | null;
  text: string;
}

interface AssignedLine<T> {
  blank: boolean;
  parts: LinePart<T>[];
}

// Gives every line, or every sentence of a line naming two or more units, its owner unit or null.
function assignParts<T extends { id: string; name: string }>(
  body: string,
  units: T[],
): AssignedLine<T>[] {
  const lines: AssignedLine<T>[] = [];
  let previous: T | null = null;
  for (const line of body.split(/\r?\n/)) {
    if (line.trim() === "") {
      lines.push({ blank: true, parts: [] });
      previous = null;
      continue;
    }
    const named = namedUnits(line, units);
    if (named.length === 1) {
      const owner = named[0] ?? null;
      lines.push({ blank: false, parts: [{ owner, text: line }] });
      previous = owner;
    } else if (named.length >= 2) {
      const parts = line
        .trim()
        .split(/(?<=[.!?;])\s+/u)
        .map((sentence) => {
          const inSentence = namedUnits(sentence, units);
          return {
            owner: inSentence.length === 1 ? (inSentence[0] ?? null) : null,
            text: sentence,
          };
        });
      lines.push({ blank: false, parts });
      previous = null;
    } else if (previous !== null && !looksLikeCodes(line, units)) {
      lines.push({ blank: false, parts: [{ owner: previous, text: line }] });
    } else {
      lines.push({ blank: false, parts: [{ owner: null, text: line }] });
      previous = null;
    }
  }
  return lines;
}

export function unitDraftBody<T extends { id: string; name: string }>(
  body: string,
  unit: T,
  units: T[],
): string {
  const kept: string[] = [];
  let namesUnit = false;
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
    if (owned.some((text) => namedUnits(text, units).some((named) => named.id === unit.id))) {
      namesUnit = true;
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

export function droppedLines<T extends { id: string; name: string }>(
  body: string,
  units: T[],
): string[] {
  return assignParts(body, units)
    .flatMap((line) => line.parts)
    .filter((part) => part.owner === null && part.text.trim() !== "")
    .map((part) => part.text.trim());
}
