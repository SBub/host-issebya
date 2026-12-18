import { notFound } from "next/navigation";
import {
  formatHoldUntil,
  formatStayDate,
  isPayNowOpen,
  parseGuestBooking,
  paymentWindowClosedText,
  tripView,
  type TripView,
} from "@/lib/bookings";
import { bookingsEnabled } from "@/lib/env";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/unit-display";
import { isUuid } from "@/lib/uuid";
import { payNow } from "@/app/trips/[bookingId]/actions";
import { HoldRefresh } from "@/app/trips/[bookingId]/hold-refresh";
import { PayNowForm } from "@/app/trips/[bookingId]/pay-now-form";

const STATE_TEXT: Record<Exclude<TripView, "held">, string> = {
  waiting: "Waiting for payment confirmation",
  confirmed: "Confirmed",
  expired: "Expired",
  cancelled: "Cancelled",
};

// The guest's trip page of one booking (issue #162). Only the booking's guest sees it (404 for
// anyone else). The ?checkout= return value only chooses what to show; nothing is written from it.
// Pay now shows only while the hold's Checkout session has at least 45 seconds left (issue #197).
export default async function TripPage({
  params,
  searchParams,
}: {
  params: Promise<{ bookingId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!bookingsEnabled()) {
    notFound();
  }
  const { bookingId } = await params;
  if (!isUuid(bookingId)) {
    notFound();
  }
  const checkout = (await searchParams).checkout;
  const checkoutParam = typeof checkout === "string" ? checkout : null;

  const supabase = await createClient();
  const result = await supabase.rpc("guest_booking", { booking_id: bookingId });
  if (result.error) {
    return failOnDbError(result, "Could not load the booking");
  }
  const booking = parseGuestBooking(result.data);
  if (!booking) {
    notFound();
  }

  const now = new Date();
  const view = tripView(booking, checkoutParam, now);
  const totalText = formatPrice(booking.total_cents, booking.currency);

  return (
    <main>
      <h1>{booking.unit_name}</h1>
      <p>{`Check-in ${formatStayDate(booking.start_date)}, check-out ${formatStayDate(booking.end_date)}`}</p>
      <p>{booking.guests_count === 1 ? "1 guest" : `${booking.guests_count} guests`}</p>
      <p>{`Total ${totalText}`}</p>
      {view === "held" && booking.hold_expires_at && isPayNowOpen(booking, now) ? (
        <>
          <p>{`Your dates are held until ${formatHoldUntil(booking.hold_expires_at, booking.timezone)}`}</p>
          <PayNowForm action={payNow.bind(null, booking.booking_id)} totalText={totalText} />
        </>
      ) : view === "held" && booking.hold_expires_at ? (
        <p role="status">
          {paymentWindowClosedText(formatHoldUntil(booking.hold_expires_at, booking.timezone))}
        </p>
      ) : view === "held" ? null : (
        <p role="status">{STATE_TEXT[view]}</p>
      )}
      {booking.status === "hold" ? <HoldRefresh /> : null}
    </main>
  );
}
