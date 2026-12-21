import { describe, expect, it } from "vitest";
import { matchRemotePattern } from "next/dist/shared/lib/match-remote-pattern";
import nextConfig from "../next.config";

// The iCal export token is in the /ical/ path: the Next.js request log must never print it.
function ignorePatterns(): RegExp[] {
  const incoming = nextConfig.logging ? nextConfig.logging.incomingRequests : undefined;
  if (typeof incoming !== "object" || !Array.isArray(incoming.ignore)) {
    throw new Error("logging.incomingRequests.ignore is not set");
  }
  return incoming.ignore;
}

const ignored = (url: string) => ignorePatterns().some((pattern) => pattern.test(url));

describe("next.config logging", () => {
  it("never logs an /ical/ export path", () => {
    expect(ignored("/ical/abcdef0123456789.ics")).toBe(true);
    expect(ignored("/ical/abc.ics?x=1")).toBe(true);
  });

  it("still logs every other path", () => {
    for (const url of ["/dashboard", "/book/123", "/dev/ical/airbnb.ics"]) {
      expect(ignored(url)).toBe(false);
    }
  });
});

// Unit photos come from the unit-photos bucket of the local stack or a hosted project only.
function imageAllowed(url: string): boolean {
  const patterns = nextConfig.images?.remotePatterns ?? [];
  return patterns.some((pattern) => matchRemotePattern(pattern, new URL(url)));
}

describe("next.config images", () => {
  const PHOTO = "00000000-0000-0000-0000-00000000000a/00000000-0000-0000-0002-00000000000a/x.jpg";

  it("allows the unit-photos bucket of the local stack and hosted Supabase", () => {
    for (const host of [
      "http://127.0.0.1:54531",
      "http://localhost:54531",
      "https://abc.supabase.co",
    ]) {
      expect(imageAllowed(`${host}/storage/v1/object/public/unit-photos/${PHOTO}`)).toBe(true);
    }
  });

  it("refuses other paths on those hosts and other hosts", () => {
    expect(imageAllowed("https://abc.supabase.co/storage/v1/object/public/other/x.jpg")).toBe(
      false,
    );
    expect(imageAllowed("http://127.0.0.1:54531/rest/v1/unit_photo")).toBe(false);
    expect(imageAllowed("http://127.0.0.1:3000/storage/v1/object/public/unit-photos/x.jpg")).toBe(
      false,
    );
    expect(imageAllowed("https://evil.example/storage/v1/object/public/unit-photos/x.jpg")).toBe(
      false,
    );
  });
});
