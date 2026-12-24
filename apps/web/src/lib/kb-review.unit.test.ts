import { describe, expect, it } from "vitest";
import { lastConfirmedText, reviewCountText } from "@/lib/kb-review";

describe("lastConfirmedText", () => {
  it.each([
    ["2026-03-14T10:11:12.123456+00:00", "Last confirmed 14 March 2026"],
    ["2026-03-14T23:59:59+00:00", "Last confirmed 14 March 2026"],
    ["2026-03-15T00:00:00+00:00", "Last confirmed 15 March 2026"],
  ])("formats %s as a UTC day", (confirmedAt, text) => {
    expect(lastConfirmedText(confirmedAt)).toBe(text);
  });
});

describe("reviewCountText", () => {
  it.each([
    [0, null],
    [1, "1 entry to review"],
    [3, "3 entries to review"],
  ])("%s", (count, text) => {
    expect(reviewCountText(count)).toBe(text);
  });
});
