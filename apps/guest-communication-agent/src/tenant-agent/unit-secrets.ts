// The output check against other units' secrets (issue #130). Rule, stated once here and in
// app_docs/tenant-agent-other-unit-secrets.md:
// - Only knowledge base entries the host marked `secret` are sources.
// - A secret value is a whitespace-separated token (edge punctuation trimmed) of 4+ characters
//   that has a digit and is neither a clock time nor a word of one of the property's unit names,
//   or that directly follows a keyword such as "code" or "password".
// - A unit-scoped entry's values belong to its unit. In a property-wide entry each segment
//   (a line or a sentence) gives a value to the unit mentioned last before it; a value with no
//   mention before it is shared (the building's front door) and never withheld.
// - A reply is withheld when it contains a value of another unit of the tenant that is neither
//   the conversation unit's own nor shared, as a whole token, spaces, dashes or dots allowed
//   between its characters.
// It is a heuristic on purpose: a false positive costs an escalation to the host, a false
// negative a leaked door code. Nothing here returns or throws with a secret value in it.

interface SecretUnit {
  id: string;
  propertyId: string;
  name: string;
}

export interface SecretEntry {
  id: string;
  propertyId: string;
  // null = property-wide.
  unitId: string | null;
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

// Start positions (UTF-16) of every whole-word occurrence of word in text.
function wholeWordStarts(text: string, word: string): number[] {
  const starts: number[] = [];
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    const before = [...text.slice(0, at)].at(-1);
    const after = [...text.slice(at + word.length)][0];
    if (!isWordChar(before) && !isWordChar(after)) {
      starts.push(at);
    }
  }
  return starts;
}

function nameWords(name: string): string[] {
  return normalize(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

interface Token {
  value: string;
  start: number;
}

// The values of one normalized text, with their positions in it.
function secretTokens(text: string, unitNameWords: ReadonlySet<string>): Token[] {
  const tokens: Token[] = [];
  let previous = "";
  for (const match of text.matchAll(/\S+/gu)) {
    const value = match[0].replace(EDGE_PUNCTUATION, "");
    const afterKeyword = KEYWORDS.has(previous);
    previous = value;
    if (value.length < MIN_VALUE_LENGTH || unitNameWords.has(value) || KEYWORDS.has(value)) {
      continue;
    }
    const digitValue = /\p{N}/u.test(value) && !CLOCK_TIME.test(value);
    if (digitValue || afterKeyword) {
      tokens.push({ value, start: match.index + match[0].indexOf(value) });
    }
  }
  return tokens;
}

export function extractSecretValues(body: string, unitNameWords: ReadonlySet<string>): string[] {
  return [...new Set(secretTokens(normalize(body), unitNameWords).map((token) => token.value))];
}

// Full names and distinctive words (in no other unit name of the property) of each unit.
function mentionWords(units: SecretUnit[]): { unitId: string; word: string }[] {
  const words = new Map(units.map((unit) => [unit.id, new Set(nameWords(unit.name))]));
  return units.flatMap((unit) => {
    const own = words.get(unit.id) ?? new Set<string>();
    const distinctive = [...own].filter(
      (word) =>
        word.length >= 2 &&
        units.every((other) => other.id === unit.id || !words.get(other.id)?.has(word)),
    );
    const full = normalize(unit.name).trim();
    return [...new Set([full, ...distinctive])]
      .filter((text) => text.length > 0)
      .map((word) => ({ unitId: unit.id, word }));
  });
}

// Every mention of a unit in one normalized segment, by start position.
function unitMentions(
  segment: string,
  words: { unitId: string; word: string }[],
): { unitId: string; start: number }[] {
  return words
    .flatMap(({ unitId, word }) =>
      wholeWordStarts(segment, word).map((start) => ({ unitId, start })),
    )
    .sort((a, b) => a.start - b.start);
}

function segments(text: string): string[] {
  return text.split(/\n|[.;!?](?=\s|$)/u);
}

interface UnitValues {
  // value -> ids of the entries it came from, per unit.
  byUnit: Map<string, Map<string, Set<string>>>;
  shared: Set<string>;
}

function secretValuesByUnit(sources: SecretSources): UnitValues {
  const byUnit = new Map<string, Map<string, Set<string>>>();
  const shared = new Set<string>();
  const unitsByProperty = new Map<string, SecretUnit[]>();
  for (const unit of sources.units) {
    unitsByProperty.set(unit.propertyId, [...(unitsByProperty.get(unit.propertyId) ?? []), unit]);
  }

  function add(unitId: string, value: string, entryId: string): void {
    const values = byUnit.get(unitId) ?? new Map<string, Set<string>>();
    values.set(value, (values.get(value) ?? new Set<string>()).add(entryId));
    byUnit.set(unitId, values);
  }

  for (const entry of sources.entries) {
    const units = unitsByProperty.get(entry.propertyId) ?? [];
    const unitNameWords = new Set(units.flatMap((unit) => nameWords(unit.name)));
    if (entry.unitId !== null) {
      for (const value of extractSecretValues(entry.body, unitNameWords)) {
        add(entry.unitId, value, entry.id);
      }
      continue;
    }
    const mentions = mentionWords(units);
    for (const segment of segments(normalize(entry.body))) {
      const segmentMentions = unitMentions(segment, mentions);
      for (const token of secretTokens(segment, unitNameWords)) {
        const owner = segmentMentions.filter((mention) => mention.start < token.start).at(-1);
        if (owner) {
          add(owner.unitId, token.value, entry.id);
        } else {
          shared.add(token.value);
        }
      }
    }
  }
  return { byUnit, shared };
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
  const { byUnit, shared } = secretValuesByUnit(sources);
  const own = byUnit.get(sources.ownUnitId) ?? new Map<string, Set<string>>();
  const text = [...normalize(reply)];
  const unitIds = new Set<string>();
  const entryIds = new Set<string>();
  for (const [unitId, values] of byUnit) {
    if (unitId === sources.ownUnitId) {
      continue;
    }
    for (const [value, entries] of values) {
      if (own.has(value) || shared.has(value) || !containsValue(text, value)) {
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
