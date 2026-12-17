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

export const MIXED_UNIT_CODES_WARNING =
  "This entry is shown to guests of every unit. Put each unit's codes in that unit's own entry.";

export const SPLIT_ENTRY_WARNING =
  "Codes for one unit belong in that unit's own entry. Split this entry so each unit's guests get only their code.";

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

// Lower case without diacritics, so "Código" and "codigo" compare equal.
function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char);
}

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

function nameWords(name: string): string[] {
  return normalize(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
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
