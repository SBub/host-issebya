import { describe, expect, it } from "vitest";
import {
  conversationLimitText,
  hostMessageLimitText,
  messageLimitText,
  retryAfterSeconds,
} from "@/lib/rate-limit";

describe("retryAfterSeconds", () => {
  it("reads the whole seconds in details", () => {
    expect(retryAfterSeconds({ details: "2400" })).toBe(2400);
  });

  it.each([undefined, null, "", "0", "-5", "1.5", "soon"])(
    "falls back to an hour for %j",
    (details) => {
      expect(retryAfterSeconds({ details })).toBe(3600);
    },
  );
});

describe("messageLimitText", () => {
  it("says when the guest can write again", () => {
    expect(messageLimitText(2400)).toBe(
      "You have sent many messages in a short time. The host will see all of them. You can write again in 40 minutes.",
    );
  });

  it.each([
    [1, "1 minute."],
    [60, "1 minute."],
    [61, "2 minutes."],
    [3600, "60 minutes."],
  ])("rounds %i seconds up to %s", (seconds, text) => {
    expect(messageLimitText(seconds).endsWith(` in ${text}`)).toBe(true);
  });
});

describe("hostMessageLimitText", () => {
  it("says when the host can write again, and nothing about a host reading", () => {
    expect(hostMessageLimitText(700)).toBe(
      "You have sent many messages in a short time. You can write again in 12 minutes.",
    );
    expect(hostMessageLimitText(1).endsWith(" in 1 minute.")).toBe(true);
  });
});

describe("conversationLimitText", () => {
  it("says when the guest can open a new chat", () => {
    expect(conversationLimitText(18_000)).toBe(
      "You have opened many chats in a short time. You can open a new one in 5 hours.",
    );
  });

  it.each([
    [30, "1 minute."],
    [1800, "30 minutes."],
    [3599, "1 hour."],
    [3600, "1 hour."],
    [3601, "2 hours."],
    [86_400, "24 hours."],
  ])("shows %i seconds as %s", (seconds, text) => {
    expect(conversationLimitText(seconds).endsWith(` in ${text}`)).toBe(true);
  });
});
