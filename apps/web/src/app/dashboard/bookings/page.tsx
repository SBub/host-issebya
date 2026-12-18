import { notFound, redirect } from "next/navigation";
import { bookingStatusText, loadHostBookings, payoutText } from "@/lib/booking-lists";
import { formatStayDate } from "@/lib/bookings";
import { bookingsEnabled } from "@/lib/env";
import { loadMemberTenants } from "@/lib/profiles";
import { bookingPath, bookingsPath, hostHomePath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/unit-display";

// The bookings of the caller's tenants (issue #163), newest stay first. RLS decides which
// bookings come back; booking_guest_names adds the guest names. Read only.
export default async function BookingsPage() {
  if (!bookingsEnabled()) {
    notFound();
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${bookingsPath}`);
  }
  const tenants = await loadMemberTenants(supabase);
  if (tenants.length === 0) {
    redirect(hostHomePath(0));
  }

  const result = await loadHostBookings(supabase);
  if ("failed" in result) {
    return failOnDbError(result.failed, "Could not load the bookings");
  }
  const bookings = result.rows;
  const now = new Date();

  return (
    <main>
      <h1>Bookings</h1>
      {bookings.length === 0 ? (
        <p>No bookings yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">Unit</th>
              <th scope="col">Check-in</th>
              <th scope="col">Check-out</th>
              <th scope="col">Guests</th>
              <th scope="col">Total</th>
              <th scope="col">Status</th>
              <th scope="col">Payout</th>
              <th scope="col">Guest</th>
            </tr>
          </thead>
          <tbody>
            {bookings.map((booking) => (
              <tr key={booking.id}>
                <td>
                  <a href={bookingPath(booking.id)}>{booking.unit_name}</a>
                  {booking.has_conflict ? <strong> Conflict</strong> : null}
                </td>
                <td>{formatStayDate(booking.start_date)}</td>
                <td>{formatStayDate(booking.end_date)}</td>
                <td>{booking.guests_count}</td>
                <td>{formatPrice(booking.total_cents, booking.currency)}</td>
                <td>{bookingStatusText(booking.status, booking.hold_expires_at, now)}</td>
                <td>{payoutText(booking)}</td>
                <td>{booking.guest_name}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
