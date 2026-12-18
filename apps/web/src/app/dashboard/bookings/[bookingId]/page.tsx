import { notFound, redirect } from "next/navigation";
import {
  cancelBookingAction,
  keepBookingAction,
} from "@/app/dashboard/bookings/[bookingId]/actions";
import { BookingActionForm } from "@/app/dashboard/bookings/[bookingId]/booking-actions";
import {
  canCancel,
  conflictText,
  eventText,
  isPaidOut,
  isRefundedOutsideApp,
  loadHostBooking,
  paymentConflictText,
  REFUNDED_OUTSIDE_APP_TEXT,
  refundProblemText,
  sourceLabel,
} from "@/lib/booking-detail";
import { bookingStatusText, payoutText } from "@/lib/booking-lists";
import { formatStayDate } from "@/lib/bookings";
import { bookingsEnabled } from "@/lib/env";
import { loadMemberTenants } from "@/lib/profiles";
import { bookingPath, bookingsPath, hostHomePath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/unit-display";
import { isUuid } from "@/lib/uuid";

const EVENT_TIME_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

// One booking of the caller's tenants (issue #166): the stay, open conflicts with "Cancel and
// refund" and "Keep this booking", payment conflict notices and the event history. RLS decides
// which booking comes back; anyone else gets a 404.
export default async function BookingPage({ params }: { params: Promise<{ bookingId: string }> }) {
  if (!bookingsEnabled()) {
    notFound();
  }
  const { bookingId } = await params;
  if (!isUuid(bookingId)) {
    notFound();
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(bookingPath(bookingId))}`);
  }
  const tenants = await loadMemberTenants(supabase);
  if (tenants.length === 0) {
    redirect(hostHomePath(0));
  }

  const result = await loadHostBooking(supabase, bookingId);
  if ("failed" in result) {
    return failOnDbError(result.failed, "Could not load the booking");
  }
  if ("notFound" in result) {
    notFound();
  }
  const { booking, events, conflicts } = result;
  const guest = booking.guest_name;
  const now = new Date();
  const openConflicts = conflicts.filter((conflict) => conflict.resolved_at === null);
  const notices = events.flatMap((event) => {
    const text = paymentConflictText(event);
    return text ? [{ id: event.id, text }] : [];
  });
  const cancelAction = cancelBookingAction.bind(null, booking.id, guest);
  const cancelLabel = `Cancel and refund ${guest}`;

  return (
    <main>
      <p>
        <a href={bookingsPath}>All bookings</a>
      </p>
      <h1>
        {booking.unit_name}, {formatStayDate(booking.start_date)} to{" "}
        {formatStayDate(booking.end_date)}
      </h1>
      <dl>
        <dt>Guest</dt>
        <dd>{guest}</dd>
        <dt>Guests</dt>
        <dd>{booking.guests_count}</dd>
        <dt>Total</dt>
        <dd>{formatPrice(booking.total_cents, booking.currency)}</dd>
        <dt>Status</dt>
        <dd>
          {booking.status === "cancelled" && booking.payment_status === "refund_pending"
            ? (refundProblemText(events) ?? "Cancelled. The refund is being processed.")
            : bookingStatusText(booking.status, booking.hold_expires_at, now)}
        </dd>
        <dt>Payout</dt>
        <dd>{payoutText(booking)}</dd>
      </dl>

      {openConflicts.length > 0 ? (
        <section>
          <h2>Open conflicts</h2>
          <ul>
            {openConflicts.map((conflict) => {
              const source = sourceLabel(conflict.source);
              return (
                <li key={conflict.id}>
                  <p>{conflictText(conflict)}</p>
                  {canCancel(booking) ? (
                    <BookingActionForm action={cancelAction} label={cancelLabel} />
                  ) : null}
                  <BookingActionForm
                    action={keepBookingAction.bind(null, booking.id, conflict.id, source)}
                    label={`Keep this booking (I will cancel on ${source})`}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {notices.length > 0 ? (
        <section>
          <h2>Payment notices</h2>
          <ul>
            {notices.map((notice) => (
              <li key={notice.id}>{notice.text}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {isPaidOut(booking) ? (
        <p>This booking was already paid out to you. To cancel it, contact support.</p>
      ) : null}
      {isRefundedOutsideApp(booking) ? <p>{REFUNDED_OUTSIDE_APP_TEXT}</p> : null}
      {openConflicts.length === 0 && canCancel(booking) ? (
        <BookingActionForm action={cancelAction} label={cancelLabel} />
      ) : null}

      <section>
        <h2>History</h2>
        {events.length === 0 ? (
          <p>No events yet.</p>
        ) : (
          <ol>
            {events.map((event) => (
              <li key={event.id}>
                {EVENT_TIME_FORMAT.format(new Date(event.created_at))} UTC: {eventText(event)}
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  );
}
