import { describe, expect, it } from "vitest";
import { bookingStatusText } from "@/lib/booking-lists";
import { TRIP_VIEW_BADGE_COLOR, tripListBadgeColor } from "@/lib/trip-badges";

const NOW = new Date("2027-01-10T12:00:00Z");
const FUTURE = "2027-01-10T12:30:00Z";
const PAST = "2027-01-10T11:30:00Z";

describe("TRIP_VIEW_BADGE_COLOR", () => {
  it("maps every trip view with a status text to its colour", () => {
    expect(TRIP_VIEW_BADGE_COLOR).toEqual({
      confirmed: "green",
      waiting: "amber",
      expired: "gray",
      cancelled: "gray",
    });
  });
});

describe("tripListBadgeColor", () => {
  it("is green for a confirmed booking", () => {
    expect(tripListBadgeColor("confirmed", null, NOW)).toBe("green");
  });

  it("is amber for a hold still waiting for payment", () => {
    expect(tripListBadgeColor("hold", FUTURE, NOW)).toBe("amber");
    expect(tripListBadgeColor("hold", null, NOW)).toBe("amber");
    expect(bookingStatusText("hold", FUTURE, NOW)).toBe("Waiting for payment");
  });

  it("is gray for a hold past its time, which reads Expired", () => {
    expect(tripListBadgeColor("hold", PAST, NOW)).toBe("gray");
    expect(bookingStatusText("hold", PAST, NOW)).toBe("Expired");
  });

  it("is gray for expired, cancelled and unknown statuses", () => {
    expect(tripListBadgeColor("expired", null, NOW)).toBe("gray");
    expect(tripListBadgeColor("cancelled", null, NOW)).toBe("gray");
    expect(tripListBadgeColor("something-else", null, NOW)).toBe("gray");
  });
});
