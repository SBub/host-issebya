// The output check against other units' secrets (issues #130, #149). Rule, stated once here and
// in app_docs/tenant-agent-other-unit-secrets.md:
// - Only ticked unit-scoped knowledge base entries (`secret`, with a unit) are sources. A ticked
//   whole-property entry never reaches the model (match_kb leaves it out), so it is not a source.
// - A value belongs to the entry's unit, by the entry's unit field, never by its text.
// - Text splits into pieces on whitespace and on a glued ":", "," or "=" ("1B:4712" gives "1b" and
//   "4712"), edge punctuation trimmed. A whitespace token that is a clock time is skipped whole.
// - A secret value is a piece of 4+ characters that is not a word of one of the property's unit
//   names nor a keyword ("code", "pin", "password", ...), and either has a digit or is letters-only
//   right after a password keyword: "password" or "senha" ("is" or "é" right after one passes it
//   on: "password is sunflower"), or "wi-fi" / "wifi" followed by a ":" (spaces allowed before
//   it). A letters-only piece in NON_VALUES is never a value.
// - The conversation unit's own values are never withheld (a value two units share is the
//   guest's own). A reply is withheld when it contains another unit's value as a whole token,
//   whitespace and one "-" or "." allowed between its characters, case and diacritics ignored.
// A false positive costs an escalation to the host, a false negative a leaked door code. Nothing
// here returns or throws with a secret value in it.

interface SecretUnit {
  id: string;
  propertyId: string;
  name: string;
}

export interface SecretEntry {
  id: string;
  propertyId: string;
  unitId: string;
  body: string;
}

export interface SecretSources {
  ownUnitId: string;
  units: SecretUnit[];
  entries: SecretEntry[];
}

export interface SecretHit {
  unitIds: string[];
  entryIds: string[];
}

const KEYWORDS = new Set(["code", "codes", "password", "passcode", "pin", "senha", "codigo"]);

const PASSWORD_KEYWORDS = new Set(["password", "senha"]);

const COLON_KEYWORDS = new Set(["wifi", "wi-fi"]);

const PASS_THROUGH = new Set(["is", "e"]);

// Letters-only pieces that are never values, even right after a password keyword.
const NON_VALUES = new Set([
  "network",
  "name",
  "rede",
  "nome",
  "below",
  "above",
  "front",
  "back",
  "changed",
  "the",
  "is",
  "here",
  "there",
  "same",
  "door",
  "box",
]);

const EDGE_PUNCTUATION = /^[.,;:!?()[\]{}"'«»]+|[.,;:!?()[\]{}"'«»]+$/gu;

const CLOCK_TIME = /^\d{1,2}[:h.]\d{2}$/u;

const MIN_VALUE_LENGTH = 4;

// Lower case without diacritics, so "Código" and "codigo" compare equal.
function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char);
}

function nameWords(name: string): string[] {
  return normalize(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

// The values of one normalized text.
function secretTokens(text: string, unitNameWords: ReadonlySet<string>): string[] {
  const values: string[] = [];
  let afterPasswordKeyword = false;
  for (const match of text.matchAll(/\S+/gu)) {
    const token = match[0];
    if (CLOCK_TIME.test(token.replace(EDGE_PUNCTUATION, ""))) {
      afterPasswordKeyword = false;
      continue;
    }
    for (const piece of token.matchAll(/[^:,=]+/gu)) {
      const value = piece[0].replace(EDGE_PUNCTUATION, "");
      const qualifies: boolean = afterPasswordKeyword;
      const pieceEnd = match.index + piece.index + piece[0].length;
      afterPasswordKeyword =
        PASSWORD_KEYWORDS.has(value) ||
        (qualifies && PASS_THROUGH.has(value)) ||
        (COLON_KEYWORDS.has(value) && /^\s*:/u.test(text.slice(pieceEnd)));
      if (value.length < MIN_VALUE_LENGTH || unitNameWords.has(value) || KEYWORDS.has(value)) {
        continue;
      }
      const hasDigit = /\p{N}/u.test(value);
      if (hasDigit || (qualifies && !NON_VALUES.has(value))) {
        values.push(value);
      }
    }
  }
  return values;
}

export function extractSecretValues(body: string, unitNameWords: ReadonlySet<string>): string[] {
  return [...new Set(secretTokens(normalize(body), unitNameWords))];
}

// value -> ids of the entries it came from, per unit.
function secretValuesByUnit(sources: SecretSources): Map<string, Map<string, Set<string>>> {
  const byUnit = new Map<string, Map<string, Set<string>>>();
  const nameWordsByProperty = new Map<string, Set<string>>();
  for (const unit of sources.units) {
    const words = nameWordsByProperty.get(unit.propertyId) ?? new Set<string>();
    for (const word of nameWords(unit.name)) words.add(word);
    nameWordsByProperty.set(unit.propertyId, words);
  }
  for (const entry of sources.entries) {
    const unitNameWords = nameWordsByProperty.get(entry.propertyId) ?? new Set<string>();
    const values = byUnit.get(entry.unitId) ?? new Map<string, Set<string>>();
    for (const value of extractSecretValues(entry.body, unitNameWords)) {
      values.set(value, (values.get(value) ?? new Set<string>()).add(entry.id));
    }
    byUnit.set(entry.unitId, values);
  }
  return byUnit;
}

const SPACE = /\s/u;

// The end of value matched at text[start], or -1. Between two characters of the value the text
// may have whitespace and one "." or "-" ("60 47", "6-0-4-7").
function spacedMatchEnd(text: string[], start: number, value: string[]): number {
  let at = start;
  for (const [index, char] of value.entries()) {
    if (index > 0 && text[at] !== char) {
      while (at < text.length && SPACE.test(text[at] as string)) at += 1;
      if (text[at] === "." || text[at] === "-") at += 1;
      while (at < text.length && SPACE.test(text[at] as string)) at += 1;
    }
    if (text[at] !== char) {
      return -1;
    }
    at += 1;
  }
  return at;
}

// The value as a whole token of the reply, spaces, dashes or dots allowed between its characters.
function containsValue(text: string[], value: string): boolean {
  const chars = [...value];
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== chars[0] || isWordChar(text[start - 1])) {
      continue;
    }
    const end = spacedMatchEnd(text, start, chars);
    if (end !== -1 && !isWordChar(text[end])) {
      return true;
    }
  }
  return false;
}

export function findOtherUnitSecrets(reply: string, sources: SecretSources): SecretHit | null {
  const byUnit = secretValuesByUnit(sources);
  const own = byUnit.get(sources.ownUnitId) ?? new Map<string, Set<string>>();
  const text = [...normalize(reply)];
  const unitIds = new Set<string>();
  const entryIds = new Set<string>();
  for (const [unitId, values] of byUnit) {
    if (unitId === sources.ownUnitId) {
      continue;
    }
    for (const [value, entries] of values) {
      if (own.has(value) || !containsValue(text, value)) {
        continue;
      }
      unitIds.add(unitId);
      for (const entryId of entries) {
        entryIds.add(entryId);
      }
    }
  }
  if (unitIds.size === 0) {
    return null;
  }
  return { unitIds: [...unitIds].sort(), entryIds: [...entryIds].sort() };
}
