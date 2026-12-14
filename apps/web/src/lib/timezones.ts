// IANA time zones for the property form. The database CHECK (private.is_iana_timezone) stays the
// final word: a zone the runtime lists but Postgres does not know is refused with 23514.

export function timeZoneOptions(current?: string): string[] {
  const zones = new Set<string>(Intl.supportedValuesOf("timeZone"));
  zones.add("UTC");
  // An existing value the runtime does not list stays selectable.
  if (current) {
    zones.add(current);
  }
  return [...zones].sort();
}

export function isKnownTimeZone(zone: string): boolean {
  return timeZoneOptions().includes(zone);
}
