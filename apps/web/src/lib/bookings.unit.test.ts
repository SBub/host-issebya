import { describe, expect, it, vi } from "vitest";
import type { BookingStripe } from "@/lib/booking-checkout";
import {
  BOOKING_REASON_TEXT,
  HOLD_ENDED_TEXT,
  HOLD_TOO_OLD_TEXT,
  PAYMENT_START_FAILED_TEXT,
  bookingReasonText,
  checkoutExistingHold,
  formatHoldUntil,
  formatStayDate,
  holdErrorText,
  holdIsPast,
  isHoldTooOld,
  isPayNowOpen,
  parseBookingPage,
  parseGuestBooking,
  parseHoldResult,
  parseStayQuery,
  paymentWindowClosedText,
  tripView,
  type GuestBooking,
} from "@/lib/bookings";
import { BOOKING_OVERLAP_TEXT } from "@/lib/db-errors";
import { fakeSupabase, ok, type FakeHandler } from "@/testing/fake-supabase";

const NOW = new Date("2027-01-01T10:00:30Z");

const BOOKING: GuestBooking = {
  booking_id: "00000000-0000-0000-000b-0000000000a1",
  tenant_id: "00000000-0000-0000-0000-00000000000a",
  property_unit_id: "00000000-0000-0000-0002-00000000000a",
  unit_name: "Unit A",
  timezone: "Europe/Lisbon",
  status: "hold",
  start_date: "2027-01-05",
  end_date: "2027-01-08",
  nights: 3,
  guests_count: 2,
  total_cents: 30000,
  currency: "EUR",
  created_at: "2027-01-01T10:00:00+00:00",
  hold_expires_at: "2027-01-01T10:36:00+00:00",
  payment_status: null,
  checkout_item_name: "Unit A, 3 nights, 2027-01-05 to 2027-01-08",
  checkout_customer_email: "guest-x@test.local",
};

describe("reason sentences", () => {
  it("has a plain sentence for every refusal code", () => {
    for (const code of [
      "bookings_disabled",
      "too_many_holds",
      "bookings_off_for_unit",
      "own_unit",
      "unavailable",
      "calendar_not_confirmed",
      "too_far_ahead_for_booking",
      "too_far_ahead",
      "in_the_past",
      "invalid_dates",
      "check_out_not_after_check_in",
      "invalid_guests",
      "too_many_guests",
    ]) {
      expect(bookingReasonText(code)).toBe(BOOKING_REASON_TEXT[code]);
      expect(bookingReasonText(code)).not.toContain("_");
    }
  });

  it("falls back to a generic sentence", () => {
    expect(bookingReasonText("something_new")).toBe("These dates cannot be booked.");
    expect(bookingReasonText(null)).toBe("These dates cannot be booked.");
  });
});

describe("holdErrorText", () => {
  it("maps the overlap, each refusal code and anything else", () => {
    expect(
      holdErrorText({
        code: "23P01",
        message: 'conflicting key value violates exclusion constraint "booking_no_overlap"',
      }),
    ).toBe(BOOKING_OVERLAP_TEXT);
    expect(holdErrorText({ code: "P0001", message: "own_unit" })).toBe(
      BOOKING_REASON_TEXT.own_unit,
    );
    expect(holdErrorText({ code: "P0001", message: "unavailable" })).toBe(
      BOOKING_REASON_TEXT.unavailable,
    );
    expect(holdErrorText({ code: "P0001", message: "too_many_holds" })).toBe(
      "You already have dates on hold. Finish paying or wait until they are released.",
    );
    expect(holdErrorText({ code: "P0001", message: "bookings_disabled" })).toBe(
      "Online booking is not open yet. Message the host instead.",
    );
    expect(holdErrorText({ code: "P0001", message: "who knows" })).toBe(PAYMENT_START_FAILED_TEXT);
    expect(holdErrorText({ code: "42501", message: "not allowed" })).toBe(
      PAYMENT_START_FAILED_TEXT,
    );
  });
});

describe("isHoldTooOld", () => {
  it("is false up to 90 seconds and true after", () => {
    expect(isHoldTooOld("2027-01-01T10:00:00Z", new Date("2027-01-01T10:01:30Z"))).toBe(false);
    expect(isHoldTooOld("2027-01-01T10:00:00Z", new Date("2027-01-01T10:01:31Z"))).toBe(true);
  });
});

describe("isPayNowOpen", () => {
  // The session of BOOKING expires at 10:33:00 (created_at + 33 minutes).
  it("is open while the session has at least 45 seconds left", () => {
    expect(isPayNowOpen(BOOKING, new Date("2027-01-01T10:32:15Z"))).toBe(true);
    expect(isPayNowOpen(BOOKING, new Date("2027-01-01T10:32:16Z"))).toBe(false);
  });
});

describe("parseStayQuery", () => {
  it("parses a valid booking link", () => {
    expect(parseStayQuery({ from: "2027-01-05", to: "2027-01-08", guests: "2" })).toEqual({
      from: "2027-01-05",
      to: "2027-01-08",
      guests: 2,
    });
    expect(parseStayQuery({ from: ["2027-01-05"], to: "2027-01-08", guests: "100" })).toEqual({
      from: "2027-01-05",
      to: "2027-01-08",
      guests: 100,
    });
  });

  it.each([
    {},
    { from: "2027-01-05", to: "2027-01-08" },
    { from: "2027-02-30", to: "2027-03-01", guests: "2" },
    { from: "05/01/2027", to: "2027-01-08", guests: "2" },
    { from: "2027-01-05", to: "2027-01-08", guests: "0" },
    { from: "2027-01-05", to: "2027-01-08", guests: "101" },
    { from: "2027-01-05", to: "2027-01-08", guests: "1.5" },
    { from: "2027-01-05", to: "2027-01-08", guests: "-1" },
  ])("refuses %j", (query) => {
    expect(parseStayQuery(query)).toBeNull();
  });
});

describe("formatting", () => {
  it("formats a stay date without shifting it", () => {
    expect(formatStayDate("2027-01-05")).toBe("Tue, 5 Jan 2027");
  });

  it("formats the hold end in the property's time zone", () => {
    expect(formatHoldUntil("2027-07-01T10:36:00Z", "Europe/Lisbon")).toBe("11:36");
    expect(formatHoldUntil("2027-07-01T10:36:00Z", "Not/AZone")).toBe("10:36 UTC");
  });
});

describe("parsers", () => {
  it("reads booking_page and refuses a bookable page without a quote", () => {
    const unit = {
      id: "u",
      name: "Unit A",
      property_name: "Property A",
      timezone: "Europe/Lisbon",
      cancellation_policy_text: null,
      max_guests: 2,
    };
    const quote = {
      nights: 1,
      nightly: [{ date: "2027-01-05", price_cents: 10000, period: null }],
      total_cents: 10000,
      currency: "EUR",
    };
    expect(
      parseBookingPage({
        bookable: true,
        reason: null,
        quote,
        calendar_fresh: true,
        hold_minutes: 36,
        unit,
      }),
    ).toEqual({
      bookable: true,
      reason: null,
      quote,
      calendar_fresh: true,
      hold_minutes: 36,
      own_hold_id: null,
      unit,
    });
    expect(
      parseBookingPage({
        bookable: false,
        reason: "unavailable",
        quote,
        own_hold_id: "00000000-0000-0000-000b-0000000000a1",
        unit,
      })?.own_hold_id,
    ).toBe("00000000-0000-0000-000b-0000000000a1");
    expect(parseBookingPage({ bookable: true, reason: null, quote: null, unit })?.bookable).toBe(
      false,
    );
    expect(parseBookingPage(null)).toBeNull();
  });

  it("reads the hold row and the guest booking row", () => {
    const hold = {
      booking_id: "b",
      status: "hold",
      hold_expires_at: "2027-01-01T10:36:00Z",
      total_cents: 1,
      currency: "EUR",
      created: true,
      created_at: "2027-01-01T10:00:00Z",
    };
    expect(parseHoldResult([hold])).toEqual(hold);
    expect(parseHoldResult([])).toBeNull();
    expect(parseGuestBooking([BOOKING])).toEqual(BOOKING);
    expect(
      parseGuestBooking([{ ...BOOKING, checkout_item_name: null, checkout_customer_email: null }]),
    ).toMatchObject({ checkout_item_name: null, checkout_customer_email: null });
    expect(parseGuestBooking([])).toBeNull();
  });
});

describe("holdIsPast", () => {
  const now = new Date("2026-12-18T10:00:00.000Z");

  it("is true at and after hold_expires_at, false before and without one", () => {
    expect(holdIsPast("2026-12-18T09:59:59.999Z", now)).toBe(true);
    expect(holdIsPast("2026-12-18T10:00:00.000Z", now)).toBe(true);
    expect(holdIsPast("2026-12-18T10:00:00.001Z", now)).toBe(false);
    expect(holdIsPast(null, now)).toBe(false);
  });
});

describe("tripView", () => {
  it.each([
    [{ status: "confirmed" }, null, "confirmed"],
    [{ status: "cancelled" }, null, "cancelled"],
    [{ status: "expired" }, null, "expired"],
    [{ status: "hold", hold_expires_at: "2027-01-01T10:00:00Z" }, null, "expired"],
    [{ status: "hold", payment_status: "open" }, "success", "waiting"],
    [{ status: "hold", payment_status: "open" }, null, "waiting"],
    [{ status: "hold", payment_status: "open" }, "cancelled", "held"],
    [{ status: "hold", payment_status: null }, "success", "held"],
  ] as const)("%j with checkout=%s is %s", (patch, checkout, view) => {
    expect(tripView({ ...BOOKING, ...patch }, checkout, NOW)).toBe(view);
  });
});

describe("checkoutExistingHold", () => {
  function setup(
    booking: GuestBooking | null,
    recordError: { code: string; message: string } | null = null,
  ) {
    const handler: FakeHandler = (call) => {
      if (call.table === "rpc:guest_booking") return ok(booking ? [booking] : []);
      if (call.table === "rpc:record_booking_checkout") {
        return recordError ? { data: null, error: recordError } : ok(true);
      }
      if (call.table === "rpc:release_booking_hold") return ok(true);
      throw new Error(`unexpected ${call.table}`);
    };
    const { client, calls } = fakeSupabase(handler);
    const create = vi.fn(async (_params: unknown, _options: { idempotencyKey: string }) => ({
      id: "cs_test_1",
      url: "https://checkout.stripe.test/1",
    }));
    const stripe: BookingStripe = { checkout: { sessions: { create } } };
    const run = (now = NOW) =>
      checkoutExistingHold({
        supabase: client,
        stripe: () => ({ stripe, baseUrl: "http://localhost:3011" }),
        now: () => now,
        bookingId: BOOKING.booking_id,
      });
    return { calls, create, run };
  }

  it("reopens the same session and records it for a held booking with an open payment", async () => {
    const { calls, create, run } = setup({ ...BOOKING, payment_status: "open" });
    await expect(run(new Date("2027-01-01T10:10:00Z"))).resolves.toEqual({
      kind: "redirect",
      url: "https://checkout.stripe.test/1",
    });
    expect(create.mock.calls[0]?.[1]).toEqual({
      idempotencyKey: `booking-checkout-${BOOKING.booking_id}`,
    });
    expect(calls.map((c) => c.table)).toEqual(["rpc:guest_booking", "rpc:record_booking_checkout"]);
  });

  it("is not_found for another guest's booking", async () => {
    const { run } = setup(null);
    await expect(run()).resolves.toEqual({ kind: "not_found" });
  });

  it("refuses a booking that is no longer held", async () => {
    const { create, run } = setup({ ...BOOKING, status: "expired" });
    await expect(run()).resolves.toMatchObject({ kind: "message", message: HOLD_ENDED_TEXT });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses once the payment window has closed, without calling Stripe", async () => {
    const { calls, create, run } = setup({ ...BOOKING, payment_status: "open" });
    await expect(run(new Date("2027-01-01T10:32:16Z"))).resolves.toEqual({
      kind: "message",
      message: paymentWindowClosedText(formatHoldUntil(BOOKING.hold_expires_at!, "Europe/Lisbon")),
      freshRequest: false,
    });
    expect(create).not.toHaveBeenCalled();
    expect(calls.map((c) => c.table)).toEqual(["rpc:guest_booking"]);
  });

  it("never releases a hold with a payment when Stripe fails", async () => {
    const { calls, create, run } = setup({ ...BOOKING, payment_status: "open" });
    create.mockRejectedValueOnce(Object.assign(new Error("boom"), { type: "StripeAPIError" }));
    await expect(run()).resolves.toMatchObject({ message: PAYMENT_START_FAILED_TEXT });
    expect(calls.map((c) => c.table)).not.toContain("rpc:release_booking_hold");
  });

  it("releases an old hold that never opened Checkout", async () => {
    const { calls, create, run } = setup(BOOKING);
    await expect(run(new Date("2027-01-01T10:05:00Z"))).resolves.toMatchObject({
      message: HOLD_TOO_OLD_TEXT,
    });
    expect(create).not.toHaveBeenCalled();
    expect(calls.map((c) => c.table)).toContain("rpc:release_booking_hold");
  });
});
