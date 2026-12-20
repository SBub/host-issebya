import { Badge, Card, Flex, Link, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { notFound, redirect } from "next/navigation";
import { bookingStatusText, loadGuestTrips } from "@/lib/booking-lists";
import { formatStayDate } from "@/lib/bookings";
import { bookingsEnabled } from "@/lib/env";
import { tripPath, tripsPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { tripListBadgeColor } from "@/lib/trip-badges";
import { PageHeader } from "@/app/page-header";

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
      <PageHeader title="My trips" />
      {trips.length === 0 ? (
        <Text as="p" color="gray">
          No trips yet.
        </Text>
      ) : (
        <Flex direction="column" gap="3">
          {trips.map((trip) => (
            <Card key={trip.booking_id} size="2">
              <Flex justify="between" align="center" gap="3" wrap="wrap">
                <Flex direction="column" gap="1">
                  <Link asChild weight="medium">
                    <NextLink href={tripPath(trip.booking_id)}>{trip.unit_name}</NextLink>
                  </Link>
                  <Text size="2" color="gray">
                    {`${formatStayDate(trip.start_date)} to ${formatStayDate(trip.end_date)}`}
                  </Text>
                </Flex>
                <Badge size="2" color={tripListBadgeColor(trip.status, trip.hold_expires_at, now)}>
                  {bookingStatusText(trip.status, trip.hold_expires_at, now)}
                </Badge>
              </Flex>
            </Card>
          ))}
        </Flex>
      )}
    </main>
  );
}
