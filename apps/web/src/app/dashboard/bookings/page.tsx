import { Badge, Link, Table, Text } from "@radix-ui/themes";
import { notFound, redirect } from "next/navigation";
import { bookingStatusText, loadHostBookings, payoutText, sortForHost } from "@/lib/booking-lists";
import { formatStayDate } from "@/lib/bookings";
import { bookingsEnabled } from "@/lib/env";
import { loadMemberTenants } from "@/lib/profiles";
import { bookingPath, bookingsPath, hostHomePath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { tripListBadgeColor } from "@/lib/trip-badges";
import { formatPrice } from "@/lib/unit-display";
import { PageHeader } from "@/app/page-header";

// The bookings of the caller's tenants (issue #163): upcoming stays first, the closest on top,
// then past stays, the most recent first. Only a booking that is not confirmed gets a status
// badge next to its unit; confirmed is the normal case. RLS decides which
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
  const now = new Date();
  const bookings = sortForHost(result.rows, now.toISOString().slice(0, 10));

  return (
    <main>
      <PageHeader title="Bookings" />
      {bookings.length === 0 ? (
        <Text as="p" color="gray">
          No bookings yet.
        </Text>
      ) : (
        <Table.Root variant="surface" size="2">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeaderCell scope="col">Unit</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell scope="col">Check-in</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell scope="col">Check-out</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell scope="col">Guests</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell scope="col">Total</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell scope="col">Payout</Table.ColumnHeaderCell>
              <Table.ColumnHeaderCell scope="col">Guest</Table.ColumnHeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {bookings.map((booking) => (
              <Table.Row key={booking.id}>
                <Table.Cell>
                  <Link href={bookingPath(booking.id)}>{booking.unit_name}</Link>
                  {booking.status === "confirmed" ? null : (
                    <>
                      {" "}
                      <Badge
                        color={tripListBadgeColor(booking.status, booking.hold_expires_at, now)}
                      >
                        {bookingStatusText(booking.status, booking.hold_expires_at, now)}
                      </Badge>
                    </>
                  )}
                  {booking.has_conflict ? (
                    <>
                      {" "}
                      <Badge color="red">Conflict</Badge>
                    </>
                  ) : null}
                </Table.Cell>
                <Table.Cell>{formatStayDate(booking.start_date)}</Table.Cell>
                <Table.Cell>{formatStayDate(booking.end_date)}</Table.Cell>
                <Table.Cell>{booking.guests_count}</Table.Cell>
                <Table.Cell>{formatPrice(booking.total_cents, booking.currency)}</Table.Cell>
                <Table.Cell>{payoutText(booking)}</Table.Cell>
                <Table.Cell>{booking.guest_name}</Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Root>
      )}
    </main>
  );
}
