import { describe, expect, it } from "vitest";
import { CHAT_OFF_TEXT, OWN_PROPERTY_TEXT, showBookingCard, stayChatView } from "@/lib/stay-view";

describe("stayChatView", () => {
  it.each([
    [{ isOwnUnit: true, chatAvailable: true }, "own"],
    [{ isOwnUnit: true, chatAvailable: false }, "own"],
    [{ isOwnUnit: false, chatAvailable: false }, "none"],
    [{ isOwnUnit: false, chatAvailable: true }, "start"],
  ] as const)("picks the view for %o", (input, view) => {
    expect(stayChatView(input)).toBe(view);
  });

  it("names the own-property text", () => {
    expect(OWN_PROPERTY_TEXT).toBe("This is your property");
  });

  it("names the chat-off note", () => {
    expect(CHAT_OFF_TEXT).toBe("Chat is not available for this unit right now.");
  });
});

describe("showBookingCard", () => {
  it.each([
    [{ bookingsEnabled: true, isOwnUnit: false }, true],
    [{ bookingsEnabled: true, isOwnUnit: true }, false],
    [{ bookingsEnabled: false, isOwnUnit: false }, false],
    [{ bookingsEnabled: false, isOwnUnit: true }, false],
  ] as const)("decides the card for %o", (input, shown) => {
    expect(showBookingCard(input)).toBe(shown);
  });
});
