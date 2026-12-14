import { describe, expect, it } from "vitest";
import {
  formatPrice,
  formatTime,
  guestsText,
  priceInputValue,
  unitTypeLabel,
} from "@/lib/unit-display";

describe("unit display", () => {
  it("formats prices from integer cents", () => {
    expect(formatPrice(12050, "EUR")).toBe("€120.50");
    expect(formatPrice(0, "USD")).toBe("$0.00");
  });

  it("cuts Postgres times to HH:MM", () => {
    expect(formatTime("15:00:00")).toBe("15:00");
    expect(formatTime(null)).toBeNull();
  });

  it("turns cents into the price input value without float error", () => {
    expect(priceInputValue(12050)).toBe("120.50");
    expect(priceInputValue(29)).toBe("0.29");
    expect(priceInputValue(0)).toBe("0.00");
  });

  it("labels types and guests", () => {
    expect(unitTypeLabel("apartment")).toBe("Apartment");
    expect(unitTypeLabel("unknown")).toBe("unknown");
    expect(guestsText(1)).toBe("Up to 1 guest");
    expect(guestsText(4)).toBe("Up to 4 guests");
  });
});
