import { describe, expect, it } from "vitest";
import { plainText } from "@/lib/plain-text";

describe("plainText", () => {
  it("removes bold, italics, inline code and heading markers", () => {
    expect(plainText("Check-in is at **15:00** and *no smoking*.")).toBe(
      "Check-in is at 15:00 and no smoking.",
    );
    expect(plainText("__Wifi__: `guest-net`")).toBe("Wifi: guest-net");
    expect(plainText("## House rules\nNo parties")).toBe("House rules\nNo parties");
  });

  it("keeps ordinary asterisks and text unchanged", () => {
    expect(plainText("2 * 3 = 6")).toBe("2 * 3 = 6");
    expect(plainText("Price: €120 per night")).toBe("Price: €120 per night");
  });
});
