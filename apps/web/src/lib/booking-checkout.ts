import type { GuestBooking } from "@/lib/bookings";
import { tripReturnPath } from "@/lib/routes";

// Stripe Checkout of a booking hold (issue #162, D5): test mode only (stripeClient), cards only,
// built only from the booking row so the guest's browser never sets a price.

type IdempotentOptions = { idempotencyKey: string };

export type BookingCheckoutParams = {
  mode: "payment";
  line_items: {
    quantity: number;
    price_data: { currency: string; unit_amount: number; product_data: { name: string } };
  }[];
  payment_method_types: ["card"];
  customer_email?: string;
  client_reference_id: string;
  metadata: { booking_id: string; tenant_id: string };
  payment_intent_data: { transfer_group: string; metadata: { booking_id: string } };
  expires_at: number;
  success_url: string;
  cancel_url: string;
};

// The part of the Stripe client the booking flow uses, so tests inject a fake and never call Stripe.
export type BookingStripe = {
  checkout: {
    sessions: {
      create(
        params: BookingCheckoutParams,
        options: IdempotentOptions,
      ): Promise<{ id: string; url: string | null }>;
    };
  };
};

// One key per booking: a double press, a browser retry and Pay now all get the same session.
export function bookingCheckoutIdempotencyKey(bookingId: string): string {
  return `booking-checkout-${bookingId}`;
}

// The session expires 31 minutes after the hold was created (Stripe's minimum is 30 minutes from
// now, which is why a hold older than 60 seconds never opens one); the hold lasts 36 minutes, so a
// payment finished at the last second still lands inside the hold.
const CHECKOUT_MINUTES_AFTER_HOLD = 31;

export function bookingCheckoutParams(
  booking: GuestBooking,
  guestEmail: string | null,
  baseUrl: string,
): BookingCheckoutParams {
  const nights = booking.nights === 1 ? "1 night" : `${booking.nights} nights`;
  return {
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: booking.currency.toLowerCase(),
          unit_amount: booking.total_cents,
          product_data: {
            name: `${booking.unit_name}, ${nights}, ${booking.start_date} to ${booking.end_date}`,
          },
        },
      },
    ],
    payment_method_types: ["card"],
    ...(guestEmail ? { customer_email: guestEmail } : {}),
    client_reference_id: booking.booking_id,
    metadata: { booking_id: booking.booking_id, tenant_id: booking.tenant_id },
    payment_intent_data: {
      transfer_group: booking.booking_id,
      metadata: { booking_id: booking.booking_id },
    },
    expires_at:
      Math.floor(Date.parse(booking.created_at) / 1000) + CHECKOUT_MINUTES_AFTER_HOLD * 60,
    success_url: `${baseUrl}${tripReturnPath(booking.booking_id, "success")}`,
    cancel_url: `${baseUrl}${tripReturnPath(booking.booking_id, "cancelled")}`,
  };
}

// Opens the booking's Checkout session. Throws when Stripe returns no URL. Never logs the URL.
export async function openBookingCheckout({
  stripe,
  booking,
  guestEmail,
  baseUrl,
}: {
  stripe: BookingStripe;
  booking: GuestBooking;
  guestEmail: string | null;
  baseUrl: string;
}): Promise<{ sessionId: string; url: string }> {
  const session = await stripe.checkout.sessions.create(
    bookingCheckoutParams(booking, guestEmail, baseUrl),
    { idempotencyKey: bookingCheckoutIdempotencyKey(booking.booking_id) },
  );
  if (!session.url) {
    throw new Error("Stripe returned a Checkout Session without a URL");
  }
  return { sessionId: session.id, url: session.url };
}
