import { describe, expect, it } from "vitest";
import { bookingLink, bookingLinkBaseFromEnv } from "@/tenant-agent/booking-link";

describe("bookingLinkBaseFromEnv", () => {
  it.each([undefined, "", "false", "1", "TRUE", "yes"])(
    "is null with BOOKINGS_ENABLED=%s",
    (flag) => {
      expect(
        bookingLinkBaseFromEnv({ BOOKINGS_ENABLED: flag, WEB_APP_URL: "https://app.test" }),
      ).toBeNull();
    },
  );

  it("is WEB_APP_URL without trailing slashes when the flag is true", () => {
    expect(
      bookingLinkBaseFromEnv({ BOOKINGS_ENABLED: "true", WEB_APP_URL: "https://app.test//" }),
    ).toBe("https://app.test");
  });
});

describe("bookingLink", () => {
  it("builds the booking page link of the stay", () => {
    expect(
      bookingLink("https://app.test/", "00000000-0000-0000-0002-00000000000a", {
        checkIn: "2027-02-03",
        checkOut: "2027-02-06",
        guests: 2,
      }),
    ).toBe(
      "https://app.test/book/00000000-0000-0000-0002-00000000000a?from=2027-02-03&to=2027-02-06&guests=2",
    );
  });
});
