import type { GuestBooking } from "@/lib/bookings";
import { tripReturnPath } from "@/lib/routes";

// Stripe Checkout of a booking hold (issues #162, #197, D5): test mode only (stripeClient), cards
// only, built only from the booking row and its Checkout snapshot (line item name and customer
// email, written once by the hold), so the guest's browser never sets a price and Pay now always
// replays the exact same parameters under the same idempotency key.

type IdempotentOptions = { idempotencyKey: string };

export type BookingCheckoutParams = {
  mode: "payment";
  line_items: {
    quantity: number;
    price_data: { currency: string; unit_amount: number; product_data: { name: string } };
  }[];
  allowed_payment_method_types: ["card"];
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

// The session expires 33 minutes after the hold was created. Stripe needs expires_at at least 30
// minutes after its now, and a hold older than 90 seconds never opens a session
// (HOLD_MAX_AGE_SECONDS in bookings.ts): 33 min - 90 s - 1 s (the floor of created_at) leaves
// 31 min 29 s, 89 s of slack for network time and clock skew. The hold lasts 36 minutes, so it
// outlives the session by 3 minutes and a payment finished at the last second lands inside it.
const CHECKOUT_MINUTES_AFTER_HOLD = 33;

// The Checkout session's expires_at (Unix seconds) of a hold: the single source for the session and
// the trip page's Pay now window.
export function checkoutExpiresAt(booking: Pick<GuestBooking, "created_at">): number {
  return Math.floor(Date.parse(booking.created_at) / 1000) + CHECKOUT_MINUTES_AFTER_HOLD * 60;
}

// Throws for a hold without a Checkout snapshot: its parameters could not be replayed identically.
export function bookingCheckoutParams(
  booking: GuestBooking,
  baseUrl: string,
): BookingCheckoutParams {
  if (booking.checkout_item_name === null) {
    throw new Error("The booking has no Checkout snapshot");
  }
  return {
    mode: "payment",
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: booking.currency.toLowerCase(),
          unit_amount: booking.total_cents,
          product_data: { name: booking.checkout_item_name },
        },
      },
    ],
    allowed_payment_method_types: ["card"],
    ...(booking.checkout_customer_email ? { customer_email: booking.checkout_customer_email } : {}),
    client_reference_id: booking.booking_id,
    metadata: { booking_id: booking.booking_id, tenant_id: booking.tenant_id },
    payment_intent_data: {
      transfer_group: booking.booking_id,
      metadata: { booking_id: booking.booking_id },
    },
    expires_at: checkoutExpiresAt(booking),
    success_url: `${baseUrl}${tripReturnPath(booking.booking_id, "success")}`,
    cancel_url: `${baseUrl}${tripReturnPath(booking.booking_id, "cancelled")}`,
  };
}

// Opens the booking's Checkout session. Throws, without calling Stripe, for a hold without a
// Checkout snapshot, and when Stripe returns no URL. Never logs the URL.
export async function openBookingCheckout({
  stripe,
  booking,
  baseUrl,
}: {
  stripe: BookingStripe;
  booking: GuestBooking;
  baseUrl: string;
}): Promise<{ sessionId: string; url: string }> {
  const session = await stripe.checkout.sessions.create(bookingCheckoutParams(booking, baseUrl), {
    idempotencyKey: bookingCheckoutIdempotencyKey(booking.booking_id),
  });
  if (!session.url) {
    throw new Error("Stripe returned a Checkout Session without a URL");
  }
  return { sessionId: session.id, url: session.url };
}
