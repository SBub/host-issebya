import { describe, expect, it } from "vitest";
import { waitingText } from "@/lib/waiting-text";

const NOW = new Date("2026-12-16T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("waitingText", () => {
  it.each([
    [-5 * MINUTE, "waiting less than a minute"],
    [0, "waiting less than a minute"],
    [MINUTE - 1, "waiting less than a minute"],
    [MINUTE, "waiting 1 minute"],
    [HOUR - 1, "waiting 59 minutes"],
    [HOUR, "waiting 1 hour"],
    [3 * HOUR, "waiting 3 hours"],
    [DAY - 1, "waiting 23 hours"],
    [DAY, "waiting 1 day"],
    [3 * DAY - 1, "waiting 2 days"],
  ])("a wait of %i ms reads %s", (ms, expected) => {
    expect(waitingText(new Date(NOW.getTime() - ms).toISOString(), NOW)).toBe(expected);
  });
});
