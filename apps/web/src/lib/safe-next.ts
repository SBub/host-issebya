const PROBE_ORIGIN = "http://safe-next.invalid";

// Any ASCII control character, whitespace or backslash.
const FORBIDDEN_CHARACTERS = /[\u0000- \u007f\\]/;

// The only way a `?next=` value reaches a redirect: returns a same-origin path (with its search
// and hash), or the fallback for anything that could leave this site.
export function safeNextPath(raw: string | null | undefined, fallback: string): string {
  if (typeof raw !== "string" || raw.length === 0) {
    return fallback;
  }
  if (!raw.startsWith("/") || raw.startsWith("//")) {
    return fallback;
  }
  if (FORBIDDEN_CHARACTERS.test(raw)) {
    return fallback;
  }

  let resolved: URL;
  try {
    resolved = new URL(raw, PROBE_ORIGIN);
  } catch {
    return fallback;
  }
  if (resolved.origin !== PROBE_ORIGIN) {
    return fallback;
  }
  // Dot segments are resolved above, so `/..//evil.com` becomes `//evil.com`: check the normalized
  // result again, the way the browser will read it.
  const path = `${resolved.pathname}${resolved.search}${resolved.hash}`;
  if (path.startsWith("//") || path.startsWith("/\\")) {
    return fallback;
  }
  let reresolved: URL;
  try {
    reresolved = new URL(path, PROBE_ORIGIN);
  } catch {
    return fallback;
  }
  if (reresolved.origin !== PROBE_ORIGIN) {
    return fallback;
  }
  return path;
}
