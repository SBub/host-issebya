import { describe, expect, it } from "vitest";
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
