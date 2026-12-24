import { describe, expect, it } from "vitest";
import { describeFeedUrl } from "@/ical/feed-url";

describe("describeFeedUrl", () => {
  const url = "https://www.airbnb.com/calendar/ical/123.ics?s=secret-token";

  it("names the host and a short hash, never the path or query", () => {
    const label = describeFeedUrl(url);
    expect(label).toMatch(/^www\.airbnb\.com #[0-9a-f]{8}$/);
    expect(label).not.toContain("secret");
    expect(label).not.toContain("calendar");
  });

  it("is stable for the same URL and differs for another token", () => {
    expect(describeFeedUrl(url)).toBe(describeFeedUrl(url));
    expect(describeFeedUrl(url)).not.toBe(describeFeedUrl(`${url}2`));
  });

  it("labels an unparseable URL without echoing it", () => {
    const label = describeFeedUrl("not a url secret");
    expect(label).toMatch(/^invalid-url #[0-9a-f]{8}$/);
  });
});
