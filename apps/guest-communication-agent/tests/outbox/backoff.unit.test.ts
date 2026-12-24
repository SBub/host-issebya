import { describe, expect, it } from "vitest";
import { MAX_ATTEMPTS, failureOutcome } from "@/outbox/backoff";

describe("failureOutcome", () => {
  it.each([
    [1, 1],
    [2, 5],
    [3, 15],
    [4, 60],
  ])("retries attempt %i after %i minutes", (attempts, minutes) => {
    expect(failureOutcome(attempts)).toEqual({ status: "pending", retryInMinutes: minutes });
  });

  it("fails from the fifth attempt on", () => {
    expect(MAX_ATTEMPTS).toBe(5);
    expect(failureOutcome(5)).toEqual({ status: "failed" });
    expect(failureOutcome(9)).toEqual({ status: "failed" });
  });
});
