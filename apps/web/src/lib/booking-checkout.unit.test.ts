import { describe, expect, it, vi } from "vitest";
import {
  bookingCheckoutIdempotencyKey,
  bookingCheckoutParams,
  openBookingCheckout,
  type BookingStripe,
} from "@/lib/booking-checkout";
import type { GuestBooking } from "@/lib/bookings";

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
  // One base night and two seasonal nights: 10000 + 15001 * 2.
  total_cents: 40002,
  currency: "EUR",
  created_at: "2027-01-01T10:00:00.123+00:00",
  hold_expires_at: "2027-01-01T10:36:00.123+00:00",
  payment_status: null,
};

const BASE = "http://localhost:3011";

function fakeStripe(result: { id: string; url: string | null }) {
  const create = vi.fn(async () => result);
  const stripe: BookingStripe = { checkout: { sessions: { create } } };
  return { stripe, create };
}

describe("bookingCheckoutParams", () => {
  it("builds the parameters from the booking row, the email and the base URL only", () => {
    expect(bookingCheckoutParams(BOOKING, "guest@test.local", BASE)).toEqual({
      mode: "payment",
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "eur",
            unit_amount: 40002,
            product_data: { name: "Unit A, 3 nights, 2027-01-05 to 2027-01-08" },
          },
        },
      ],
      payment_method_types: ["card"],
      customer_email: "guest@test.local",
      client_reference_id: BOOKING.booking_id,
      metadata: { booking_id: BOOKING.booking_id, tenant_id: BOOKING.tenant_id },
      payment_intent_data: {
        transfer_group: BOOKING.booking_id,
        metadata: { booking_id: BOOKING.booking_id },
      },
      expires_at: Math.floor(Date.parse(BOOKING.created_at) / 1000) + 1860,
      success_url: `${BASE}/trips/${BOOKING.booking_id}?checkout=success`,
      cancel_url: `${BASE}/trips/${BOOKING.booking_id}?checkout=cancelled`,
    });
  });

  it("expires 31 minutes (1860 s) after the hold was created, in whole seconds", () => {
    const params = bookingCheckoutParams(BOOKING, null, BASE);
    expect(params.expires_at).toBe(Date.UTC(2027, 0, 1, 10, 31, 0) / 1000);
    expect(Number.isInteger(params.expires_at)).toBe(true);
  });

  it("omits the email when there is none and says 1 night for one night", () => {
    const params = bookingCheckoutParams(
      { ...BOOKING, nights: 1, end_date: "2027-01-06" },
      null,
      BASE,
    );
    expect(params).not.toHaveProperty("customer_email");
    expect(params.line_items[0]?.price_data.product_data.name).toBe(
      "Unit A, 1 night, 2027-01-05 to 2027-01-06",
    );
  });

  it("gives byte-identical parameters and key for the same booking", () => {
    expect(JSON.stringify(bookingCheckoutParams(BOOKING, "g@test.local", BASE))).toBe(
      JSON.stringify(bookingCheckoutParams({ ...BOOKING }, "g@test.local", BASE)),
    );
    expect(bookingCheckoutIdempotencyKey(BOOKING.booking_id)).toBe(
      `booking-checkout-${BOOKING.booking_id}`,
    );
  });
});

describe("openBookingCheckout", () => {
  it("creates the session with the booking's key and returns its id and URL", async () => {
    const { stripe, create } = fakeStripe({
      id: "cs_test_1",
      url: "https://checkout.stripe.test/1",
    });
    await expect(
      openBookingCheckout({ stripe, booking: BOOKING, guestEmail: null, baseUrl: BASE }),
    ).resolves.toEqual({ sessionId: "cs_test_1", url: "https://checkout.stripe.test/1" });
    expect(create).toHaveBeenCalledWith(bookingCheckoutParams(BOOKING, null, BASE), {
      idempotencyKey: `booking-checkout-${BOOKING.booking_id}`,
    });
  });

  it("throws when Stripe returns no URL", async () => {
    const { stripe } = fakeStripe({ id: "cs_test_1", url: null });
    await expect(
      openBookingCheckout({ stripe, booking: BOOKING, guestEmail: null, baseUrl: BASE }),
    ).rejects.toThrow(/without a URL/);
  });
});
