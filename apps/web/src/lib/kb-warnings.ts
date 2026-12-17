// The host warning for a whole-property knowledge base entry of a multi-unit property that names
// any unit and looks like it holds codes (issues #130, #143), and the code heuristic behind it,
// which also pre-ticks a new entry's "Contains codes or passwords" box: a run of 3+ digits outside
// the unit names, or a code keyword. Such an entry reaches the assistant for every unit's guests. The unit matching is the agent's
// (apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts): a unit's full name or a word
// of it that is in no other unit name, case-insensitive, whole words only.

export const MIXED_UNIT_CODES_WARNING =
  "This entry is shown to guests of every unit. Put each unit's codes in that unit's own entry. Tick 'Contains codes or passwords' so the assistant never sends them to other units.";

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

export function mixedUnitCodesWarning({
  body,
  appliesTo,
  units,
}: {
  body: string;
  appliesTo: string;
  units: { id: string; name: string }[];
}): string | null {
  if (appliesTo !== "" || units.length < 2) {
    return null;
  }
  const text = normalize(body);
  const words = new Map(units.map((unit) => [unit.id, new Set(nameWords(unit.name))]));
  const mentioned = units.filter((unit) => {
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
  if (mentioned.length === 0) {
    return null;
  }
  return looksLikeCodes(body, units) ? MIXED_UNIT_CODES_WARNING : null;
}
