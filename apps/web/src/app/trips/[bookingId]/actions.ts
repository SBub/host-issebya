"use server";

import { notFound, redirect } from "next/navigation";
import { checkoutExistingHold, type PayFormState } from "@/lib/bookings";
import { bookingStripe } from "@/lib/booking-stripe";
import { bookingsEnabled } from "@/lib/env";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// Pay now on the trip page: the same Checkout session of a hold that is still live (same
// idempotency key), recorded once. Never releases a hold that has a payment.
export async function payNow(bookingId: string, prev: PayFormState): Promise<PayFormState> {
  if (!bookingsEnabled() || !isUuid(bookingId)) {
    notFound();
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    notFound();
  }
  const outcome = await checkoutExistingHold({
    supabase,
    stripe: bookingStripe,
    guestEmail: user.email ?? null,
    now: () => new Date(),
    bookingId,
  });
  if (outcome.kind === "not_found") {
    notFound();
  }
  if (outcome.kind === "auth") {
    return failOnDbError(outcome.result, "Could not load the booking");
  }
  if (outcome.kind === "message") {
    return { message: outcome.message, requestId: null, round: prev.round + 1 };
  }
  redirect(outcome.url);
}
