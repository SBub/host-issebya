"use server";

import { randomUUID } from "node:crypto";
import { notFound, redirect } from "next/navigation";
import { holdAndCheckout, parseStayQuery, type PayFormState } from "@/lib/bookings";
import { bookingsEnabled } from "@/lib/env";
import { bookingStripe } from "@/lib/booking-stripe";
import { bookPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

const RELOAD_TEXT = "This page is out of date. Please reload it.";

// Pay on the booking page: hold the stay, open Stripe Checkout, record it and redirect. Only the
// unit id, the stay and the request id leave the browser; the price comes from the database and
// the Checkout parameters from the booking row. client_request_id is rendered once per page, so a
// double press or a retry finds the same hold and the same session.
export async function payForStay(
  unitId: string,
  prev: PayFormState,
  formData: FormData,
): Promise<PayFormState> {
  if (!bookingsEnabled()) {
    notFound();
  }
  const requestId = formData.get("client_request_id");
  const stay = parseStayQuery({
    from: String(formData.get("from") ?? ""),
    to: String(formData.get("to") ?? ""),
    guests: String(formData.get("guests") ?? ""),
  });
  if (!isUuid(unitId) || typeof requestId !== "string" || !isUuid(requestId) || !stay) {
    return { message: RELOAD_TEXT, requestId: null, round: prev.round + 1 };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(bookPath(unitId, stay))}`);
  }

  const guest = await supabase.rpc("ensure_guest", { name: null });
  if (guest.error) {
    return failOnDbError(guest, "Could not create the guest profile");
  }

  const outcome = await holdAndCheckout({
    supabase,
    stripe: bookingStripe,
    guestEmail: user.email ?? null,
    now: () => new Date(),
    unitId,
    stay,
    clientRequestId: requestId,
  });
  if (outcome.kind === "auth") {
    return failOnDbError(outcome.result, "Could not hold the stay");
  }
  if (outcome.kind === "message") {
    return {
      message: outcome.message,
      requestId: outcome.freshRequest ? randomUUID() : null,
      round: prev.round + 1,
    };
  }
  redirect(outcome.url);
}
