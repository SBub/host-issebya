"use server";

import { revalidatePath } from "next/cache";
import { isAuthError } from "@/lib/auth-errors";
import { BAD_BOOKING_TEXT, REFUND_RETRY_TEXT, cancelErrorText } from "@/lib/booking-detail";
import { bookingRefundEvent, sendBookingRefundEvent } from "@/lib/booking-refund-events";
import { dbErrorText } from "@/lib/db-errors";
import { nextFormState, type FormState } from "@/lib/form-state";
import { bookingPath, bookingsPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";

// The host cancels a confirmed booking with a full refund (issue #166). The ids are bound from the
// route; cancel_booking_by_host checks membership, the status and the payout, and is idempotent.
// Then the refund job is asked to refund; a lost event is sent again by the hold sweeper.
export async function cancelBookingAction(
  bookingId: string,
  guestName: string,
  prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  if (!isUuid(bookingId)) {
    return nextFormState(prev, { status: "error", message: BAD_BOOKING_TEXT });
  }
  const supabase = await createClient();
  const result = await supabase.rpc("cancel_booking_by_host", {
    booking_id: bookingId,
    reason: "host_cancelled",
  });
  if (result.error) {
    if (isAuthError(result)) {
      return failOnDbError(result, "Could not cancel the booking");
    }
    return nextFormState(prev, { status: "error", message: cancelErrorText(result.error) });
  }
  const row = (result.data as { payment_id: string | null }[] | null)?.[0];
  let message = `Cancelled. ${guestName} will get a full refund.`;
  if (row?.payment_id) {
    try {
      await sendBookingRefundEvent(bookingRefundEvent(bookingId));
    } catch {
      console.warn("[bookings] refund event not sent", { booking_id: bookingId });
      message = REFUND_RETRY_TEXT;
    }
  }
  revalidatePath(bookingPath(bookingId));
  revalidatePath(bookingsPath);
  return nextFormState(prev, { status: "saved", message });
}

// The host keeps the booking despite a conflict and cancels on the other platform.
export async function keepBookingAction(
  bookingId: string,
  conflictId: string,
  source: string,
  prev: FormState,
  _formData: FormData,
): Promise<FormState> {
  if (!isUuid(bookingId) || !isUuid(conflictId)) {
    return nextFormState(prev, { status: "error", message: BAD_BOOKING_TEXT });
  }
  const supabase = await createClient();
  const result = await supabase.rpc("keep_booking_despite_conflict", { conflict_id: conflictId });
  if (result.error) {
    if (isAuthError(result)) {
      return failOnDbError(result, "Could not keep the booking");
    }
    return nextFormState(prev, { status: "error", message: dbErrorText(result.error) });
  }
  revalidatePath(bookingPath(bookingId));
  revalidatePath(bookingsPath);
  return nextFormState(prev, {
    status: "saved",
    message: `Kept. Cancel the other booking on ${source}.`,
  });
}
