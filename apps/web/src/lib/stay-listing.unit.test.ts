import { describe, expect, it } from "vitest";
import {
  AMENITY_PREVIEW_COUNT,
  amenityIconKey,
  amenityPreview,
  bookingCardHref,
  needsClamp,
  nextDay,
  textParagraphs,
} from "@/lib/stay-listing";

const UNIT_ID = "00000000-0000-0000-0002-00000000000a";

describe("amenityIconKey", () => {
  it.each([
    ["Wi-Fi", "wifi"],
    ["WIFI", "wifi"],
    ["Free wifi", "wifi"],
    ["Fully equipped Kitchen", "kitchen"],
    ["Free parking on premises", "parking"],
    ["Washing machine", "washer"],
    ["Tumble dryer", "dryer"],
    ["Air conditioning", "airConditioning"],
    ["Central heating", "heating"],
    ["Smart TV", "tv"],
    ["Dedicated workspace", "workspace"],
    ["Desk", "workspace"],
    ["Balcony", "balcony"],
    ["Terrace", "balcony"],
    ["Patio", "balcony"],
    ["Garden", "garden"],
    ["Backyard", "garden"],
    ["Pool", "pool"],
    ["Crib", "crib"],
    ["Baby cot", "crib"],
    ["Coffee maker", "coffee"],
    ["Dishwasher", "dishwasher"],
    ["Iron", "iron"],
    ["Hair dryer", "hairDryer"],
    ["Towels", "towels"],
    ["Bed linens", "linens"],
    ["Pets allowed", "pets"],
    ["Elevator", "elevator"],
    ["Fireplace", "fireplace"],
    ["Sea view", "view"],
    ["Beach view", "view"],
  ])("maps %s to %s", (label, key) => {
    expect(amenityIconKey(label)).toBe(key);
  });

  it.each([
    ["Hair dryer", "hairDryer"],
    ["Dishwasher", "dishwasher"],
    ["Cottage garden", "garden"],
    ["Environment friendly", "check"],
    ["Sauna", "check"],
  ])("prefers the specific rule for %s", (label, key) => {
    expect(amenityIconKey(label)).toBe(key);
  });
});

describe("amenityPreview", () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => `Amenity ${i + 1}`);

  it("shows a short list whole", () => {
    expect(amenityPreview(list(3))).toEqual({ shown: list(3), total: 3, hasMore: false });
  });

  it("has no more at exactly ten", () => {
    expect(AMENITY_PREVIEW_COUNT).toBe(10);
    expect(amenityPreview(list(10))).toEqual({ shown: list(10), total: 10, hasMore: false });
  });

  it("shows the first ten of twelve", () => {
    expect(amenityPreview(list(12))).toEqual({ shown: list(10), total: 12, hasMore: true });
  });
});

describe("textParagraphs", () => {
  it("splits on line breaks and drops blank lines", () => {
    expect(textParagraphs("a\nb\n\nc")).toEqual(["a", "b", "c"]);
    expect(textParagraphs("a  \r\nb")).toEqual(["a", "b"]);
    expect(textParagraphs(" \n\n  ")).toEqual([]);
  });
});

describe("needsClamp", () => {
  it("leaves short texts alone", () => {
    expect(needsClamp("A bright flat by the sea.")).toBe(false);
    expect(needsClamp("a\nb\nc\nd")).toBe(false);
  });

  it("clamps more than four lines", () => {
    expect(needsClamp("a\nb\nc\nd\ne")).toBe(true);
    expect(needsClamp("x".repeat(400))).toBe(true);
  });
});

describe("nextDay", () => {
  it("rolls over months, years and leap days", () => {
    expect(nextDay("2026-12-22")).toBe("2026-12-23");
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(nextDay("2028-02-28")).toBe("2028-02-29");
  });
});

describe("bookingCardHref", () => {
  const base = {
    unitId: UNIT_ID,
    from: "2026-12-22",
    to: "2026-12-25",
    guests: 2,
    today: "2026-12-16",
    maxGuests: 4,
  };

  it("links to the booking page with from, to and guests", () => {
    expect(bookingCardHref(base)).toBe(`/book/${UNIT_ID}?from=2026-12-22&to=2026-12-25&guests=2`);
  });

  it.each([
    ["checkout equal to check-in", { to: "2026-12-22" }],
    ["checkout before check-in", { to: "2026-12-20" }],
    ["check-in before today", { from: "2026-12-15" }],
    ["no guests", { guests: 0 }],
    ["more guests than the unit takes", { guests: 5 }],
    ["an empty date", { from: "" }],
    ["a malformed date", { to: "2026-13-40" }],
  ])("is null for %s", (_, change) => {
    expect(bookingCardHref({ ...base, ...change })).toBeNull();
  });
});
