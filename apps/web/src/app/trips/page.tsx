import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { bookingStatusText, loadGuestTrips } from "@/lib/booking-lists";
import { formatStayDate } from "@/lib/bookings";
import { bookingsEnabled } from "@/lib/env";
import { tripPath, tripsPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";

// The caller's own bookings (issue #163), newest stay first, each linking to its trip page. A
// login without a guest row gets the empty list.
export default async function TripsPage() {
  if (!bookingsEnabled()) {
    notFound();
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${tripsPath}`);
  }

  const result = await loadGuestTrips(supabase);
  if ("failed" in result) {
    return failOnDbError(result.failed, "Could not load your trips");
  }
  const trips = result.rows;
  const now = new Date();

  return (
    <main>
      <h1>My trips</h1>
      {trips.length === 0 ? (
        <p>No trips yet.</p>
      ) : (
        <ul>
          {trips.map((trip) => (
            <li key={trip.booking_id}>
              <Link href={tripPath(trip.booking_id)}>{trip.unit_name}</Link>{" "}
              <span>{`${formatStayDate(trip.start_date)} to ${formatStayDate(trip.end_date)}`}</span>{" "}
              <span>{bookingStatusText(trip.status, trip.hold_expires_at, now)}</span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
