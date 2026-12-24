import { describe, expect, it } from "vitest";
import { isKnownTimeZone, timeZoneOptions } from "@/lib/timezones";

describe("timeZoneOptions", () => {
  it("lists IANA zones plus UTC, sorted and without duplicates", () => {
    const zones = timeZoneOptions();
    expect(zones).toContain("Europe/Lisbon");
    expect(zones).toContain("UTC");
    expect(zones).toEqual([...zones].sort());
    expect(new Set(zones).size).toBe(zones.length);
  });

  it("keeps an existing value the runtime does not list", () => {
    expect(timeZoneOptions("Etc/Unlisted")).toContain("Etc/Unlisted");
    expect(timeZoneOptions()).not.toContain("Etc/Unlisted");
  });

  it("knows listed zones only", () => {
    expect(isKnownTimeZone("Europe/Madrid")).toBe(true);
    expect(isKnownTimeZone("Mars/Olympus")).toBe(false);
  });
});
