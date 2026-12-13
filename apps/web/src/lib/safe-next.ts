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
  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}
