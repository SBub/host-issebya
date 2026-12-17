// The output check against other units' secrets (issue #130). Rule, stated once here and in
// app_docs/tenant-agent-other-unit-secrets.md:
// - Only knowledge base entries the host marked `secret` are sources.
// - Text splits into pieces on whitespace and on a glued ":", "," or "=" ("1B:4712" gives "1b" and
//   "4712"), edge punctuation trimmed. A whitespace token that is a clock time is skipped whole.
// - A secret value is a piece of 4+ characters that is not a word of one of the property's unit
//   names nor a keyword ("code", "pin", "password", ...), and either has a digit or is letters-only
//   right after a password keyword: "password" or "senha" ("is" or "é" right after one passes it
//   on: "password is sunflower"), or "wi-fi" / "wifi" followed by a ":" (spaces allowed before
//   it). A letters-only piece in NON_VALUES is never a value.
// - A unit-scoped entry's values belong to its unit. In a property-wide entry, the body splits
//   into lines and each line into sentences (segments). Each value pairs with its nearest unit
//   mention in the segment: the gap between them is tight when it holds no other value and no
//   list separator ("," "/" "|" "&" "and" "then" "depois"). The owner is the mention after the
//   value when the gap is tight and only a backward connector ("for", "para", "of", "do", "da",
//   "de", "(", "-": "5813 for 1A"); else the mention before when tight ("1A: 5813"); else the
//   mention after when tight ("5813 1A"). A value in a segment that names no unit goes to the
//   block's unit: a segment naming units starts a block that runs until the next such segment
//   or a blank line, and counts when it names exactly one unit. Failing that, the value goes by
//   the units the whole entry names: none, shared (the building's front door) and never withheld;
//   one, that unit; more, unattributed, foreign to every guest.
// - A reply is withheld when it contains a value of another unit of the tenant, or an unattributed
//   value, that is neither the conversation unit's own nor shared, as a whole token, spaces, dashes
//   or dots allowed between its characters.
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
        tokens.push({ value, start: match.index + piece.index + piece[0].indexOf(value) });
      }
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

type Mention = { unitId: string; start: number; end: number };

// Every mention of a unit in one normalized segment, by start position.
function unitMentions(segment: string, words: { unitId: string; word: string }[]): Mention[] {
  return words
    .flatMap(({ unitId, word }) =>
      wholeWordStarts(segment, word).map((start) => ({ unitId, start, end: start + word.length })),
    )
    .sort((a, b) => a.start - b.start);
}

const LIST_SEPARATOR = /[,/|&]|(?<![\p{L}\p{N}])(?:and|then|depois)(?![\p{L}\p{N}])/u;

const BACKWARD_CONNECTORS = new Set(["for", "para", "of", "do", "da", "de", "(", "-"]);

// The unit a value pairs with inside its own segment (see the rule at the top), if any.
function pairedOwner(
  segment: string,
  token: Token,
  values: Token[],
  mentions: Mention[],
): string | undefined {
  const tokenEnd = token.start + token.value.length;
  const before = mentions
    .filter((mention) => mention.end <= token.start)
    .reduce<Mention | undefined>(
      (best, m) => (best === undefined || m.end > best.end ? m : best),
      undefined,
    );
  const after = mentions.find((mention) => mention.start >= tokenEnd);
  const tight = (from: number, to: number): boolean =>
    !values.some((other) => other !== token && other.start >= from && other.start < to) &&
    !LIST_SEPARATOR.test(segment.slice(from, to));
  const afterTight = after !== undefined && tight(tokenEnd, after.start);
  if (afterTight && BACKWARD_CONNECTORS.has(segment.slice(tokenEnd, after.start).trim())) {
    return after.unitId;
  }
  if (before !== undefined && tight(before.end, token.start)) {
    return before.unitId;
  }
  return afterTight ? after.unitId : undefined;
}

interface Unattributed {
  entryIds: Set<string>;
  unitIds: Set<string>;
}

interface UnitValues {
  // value -> ids of the entries it came from, per unit.
  byUnit: Map<string, Map<string, Set<string>>>;
  shared: Set<string>;
  unattributed: Map<string, Unattributed>;
}

function secretValuesByUnit(sources: SecretSources): UnitValues {
  const byUnit = new Map<string, Map<string, Set<string>>>();
  const shared = new Set<string>();
  const unattributed = new Map<string, Unattributed>();
  const unitsByProperty = new Map<string, SecretUnit[]>();
  for (const unit of sources.units) {
    unitsByProperty.set(unit.propertyId, [...(unitsByProperty.get(unit.propertyId) ?? []), unit]);
  }

  function add(unitId: string, value: string, entryId: string): void {
    const values = byUnit.get(unitId) ?? new Map<string, Set<string>>();
    values.set(value, (values.get(value) ?? new Set<string>()).add(entryId));
    byUnit.set(unitId, values);
  }

  function addUnattributed(value: string, entryId: string, unitIds: Set<string>): void {
    const current = unattributed.get(value) ?? { entryIds: new Set(), unitIds: new Set() };
    current.entryIds.add(entryId);
    for (const unitId of unitIds) current.unitIds.add(unitId);
    unattributed.set(value, current);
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
    const words = mentionWords(units);
    // One entry per line; null marks a blank line, which ends a block.
    const lines = normalize(entry.body)
      .split("\n")
      .map((line) =>
        line.trim().length === 0
          ? null
          : line
              .split(/[.;!?](?=\s|$)/u)
              .filter((segment) => segment.trim().length > 0)
              .map((segment) => ({
                segment,
                values: secretTokens(segment, unitNameWords),
                mentions: unitMentions(segment, words),
              })),
      );
    const entryUnits = new Set(
      lines.flatMap((line) => (line ?? []).flatMap((seg) => seg.mentions.map((m) => m.unitId))),
    );
    let blockUnits = new Set<string>();
    for (const line of lines) {
      if (line === null) {
        blockUnits = new Set();
        continue;
      }
      for (const { segment, values, mentions } of line) {
        for (const token of values) {
          const owner =
            pairedOwner(segment, token, values, mentions) ??
            (mentions.length === 0 && blockUnits.size === 1 ? [...blockUnits][0] : undefined) ??
            (entryUnits.size === 1 ? [...entryUnits][0] : undefined);
          if (owner !== undefined) {
            add(owner, token.value, entry.id);
          } else if (entryUnits.size === 0) {
            shared.add(token.value);
          } else {
            addUnattributed(token.value, entry.id, entryUnits);
          }
        }
        if (mentions.length > 0) {
          blockUnits = new Set(mentions.map((mention) => mention.unitId));
        }
      }
    }
  }
  return { byUnit, shared, unattributed };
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
  const { byUnit, shared, unattributed } = secretValuesByUnit(sources);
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
  for (const [value, found] of unattributed) {
    if (own.has(value) || shared.has(value) || !containsValue(text, value)) {
      continue;
    }
    const others = [...found.unitIds].filter((unitId) => unitId !== sources.ownUnitId);
    for (const unitId of others.length > 0 ? others : found.unitIds) {
      unitIds.add(unitId);
    }
    for (const entryId of found.entryIds) {
      entryIds.add(entryId);
    }
  }
  if (unitIds.size === 0) {
    return null;
  }
  return { unitIds: [...unitIds].sort(), entryIds: [...entryIds].sort() };
}
