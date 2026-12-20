import type Stripe from "stripe";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  bookingCheckoutIdempotencyKey,
  bookingCheckoutParams,
  checkoutExpiresAt,
  openBookingCheckout,
  type BookingCheckoutParams,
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
  checkout_item_name: "Unit A, 3 nights, 2027-01-05 to 2027-01-08",
  checkout_customer_email: "guest@test.local",
};

const BASE = "http://localhost:3011";

function fakeStripe(result: { id: string; url: string | null }) {
  const create = vi.fn(async () => result);
  const stripe: BookingStripe = { checkout: { sessions: { create } } };
  return { stripe, create };
}

describe("bookingCheckoutParams", () => {
  it("builds the parameters from the booking row, its snapshot and the base URL only", () => {
    expect(bookingCheckoutParams(BOOKING, BASE)).toEqual({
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
      allowed_payment_method_types: ["card"],
      customer_email: "guest@test.local",
      client_reference_id: BOOKING.booking_id,
      metadata: { booking_id: BOOKING.booking_id, tenant_id: BOOKING.tenant_id },
      payment_intent_data: {
        transfer_group: BOOKING.booking_id,
        metadata: { booking_id: BOOKING.booking_id },
      },
      expires_at: Math.floor(Date.parse(BOOKING.created_at) / 1000) + 1980,
      success_url: `${BASE}/trips/${BOOKING.booking_id}?checkout=success`,
      cancel_url: `${BASE}/trips/${BOOKING.booking_id}?checkout=cancelled`,
    });
  });

  it("limits the session to cards with allowed_payment_method_types, never payment_method_types", () => {
    const params = bookingCheckoutParams(BOOKING, BASE);
    expect(params.allowed_payment_method_types).toEqual(["card"]);
    expect(params).not.toHaveProperty("payment_method_types");
  });

  it("sends only parameters the pinned Stripe SDK accepts on Checkout Session create", () => {
    // Checked by tsc: a key Stripe drops from SessionCreateParams fails typecheck, not production.
    expectTypeOf<
      Exclude<keyof BookingCheckoutParams, keyof Stripe.Checkout.SessionCreateParams>
    >().toBeNever();
  });

  it("expires 33 minutes (1980 s) after the hold was created, in whole seconds", () => {
    const params = bookingCheckoutParams(BOOKING, BASE);
    expect(params.expires_at).toBe(Date.UTC(2027, 0, 1, 10, 33, 0) / 1000);
    expect(params.expires_at).toBe(checkoutExpiresAt(BOOKING));
    expect(Number.isInteger(params.expires_at)).toBe(true);
  });

  it("leaves at least a minute above Stripe's 30 minutes for a hold opened at the 90 s cutoff", () => {
    // created_at with a fractional second (the floor costs up to 1 s), opened 90 s later.
    const booking = { ...BOOKING, created_at: "2027-01-01T10:00:00.999+00:00" };
    const nowSeconds = (Date.parse(booking.created_at) + 90_000) / 1000;
    expect(bookingCheckoutParams(booking, BASE).expires_at - nowSeconds).toBeGreaterThanOrEqual(
      1800 + 60,
    );
  });

  it("omits the email when the snapshot has none", () => {
    const params = bookingCheckoutParams({ ...BOOKING, checkout_customer_email: null }, BASE);
    expect(params).not.toHaveProperty("customer_email");
  });

  it("gives byte-identical parameters after a unit rename or an email change", () => {
    const renamed = { ...BOOKING, unit_name: "Unit A renamed" };
    expect(JSON.stringify(bookingCheckoutParams(renamed, BASE))).toBe(
      JSON.stringify(bookingCheckoutParams(BOOKING, BASE)),
    );
    expect(bookingCheckoutParams(renamed, BASE).line_items[0]?.price_data.product_data.name).toBe(
      "Unit A, 3 nights, 2027-01-05 to 2027-01-08",
    );
    expect(bookingCheckoutIdempotencyKey(BOOKING.booking_id)).toBe(
      `booking-checkout-${BOOKING.booking_id}`,
    );
  });

  it("throws for a hold without a Checkout snapshot", () => {
    expect(() => bookingCheckoutParams({ ...BOOKING, checkout_item_name: null }, BASE)).toThrow(
      /no Checkout snapshot/,
    );
  });
});

describe("openBookingCheckout", () => {
  it("creates the session with the booking's key and returns its id and URL", async () => {
    const { stripe, create } = fakeStripe({
      id: "cs_test_1",
      url: "https://checkout.stripe.test/1",
    });
    await expect(openBookingCheckout({ stripe, booking: BOOKING, baseUrl: BASE })).resolves.toEqual(
      { sessionId: "cs_test_1", url: "https://checkout.stripe.test/1" },
    );
    expect(create).toHaveBeenCalledWith(bookingCheckoutParams(BOOKING, BASE), {
      idempotencyKey: `booking-checkout-${BOOKING.booking_id}`,
    });
  });

  it("throws when Stripe returns no URL", async () => {
    const { stripe } = fakeStripe({ id: "cs_test_1", url: null });
    await expect(openBookingCheckout({ stripe, booking: BOOKING, baseUrl: BASE })).rejects.toThrow(
      /without a URL/,
    );
  });

  it("throws without calling Stripe for a hold without a Checkout snapshot", async () => {
    const { stripe, create } = fakeStripe({
      id: "cs_test_1",
      url: "https://checkout.stripe.test/1",
    });
    await expect(
      openBookingCheckout({
        stripe,
        booking: { ...BOOKING, checkout_item_name: null },
        baseUrl: BASE,
      }),
    ).rejects.toThrow(/no Checkout snapshot/);
    expect(create).not.toHaveBeenCalled();
  });
});
