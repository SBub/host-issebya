// Unit-name normalisation shared by the web knowledge base warnings
// (apps/web/src/lib/kb-warnings.ts) and the agent's other-unit secret check
// (apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts), so both agree on what a unit
// name is. Pure functions only.

// Lower case without diacritics, so "Código" and "codigo" compare equal.
export function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char);
}

export function nameWords(name: string): string[] {
  return normalize(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}
