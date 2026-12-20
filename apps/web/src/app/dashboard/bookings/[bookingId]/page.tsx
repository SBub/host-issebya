import { Badge, Box, Callout, Card, DataList, Flex, Heading, Link, Text } from "@radix-ui/themes";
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
import { tripListBadgeColor } from "@/lib/trip-badges";
import { formatPrice } from "@/lib/unit-display";
import { isUuid } from "@/lib/uuid";
import { PageHeader } from "@/app/page-header";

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
      <Box mb="3">
        <Link href={bookingsPath} size="2">
          All bookings
        </Link>
      </Box>
      <PageHeader
        title={`${booking.unit_name}, ${formatStayDate(booking.start_date)} to ${formatStayDate(booking.end_date)}`}
      />
      <Card size="2" mb="4">
        <DataList.Root orientation={{ initial: "vertical", sm: "horizontal" }}>
          <DataList.Item>
            <DataList.Label>Guest</DataList.Label>
            <DataList.Value>{guest}</DataList.Value>
          </DataList.Item>
          <DataList.Item>
            <DataList.Label>Guests</DataList.Label>
            <DataList.Value>{booking.guests_count}</DataList.Value>
          </DataList.Item>
          <DataList.Item>
            <DataList.Label>Total</DataList.Label>
            <DataList.Value>{formatPrice(booking.total_cents, booking.currency)}</DataList.Value>
          </DataList.Item>
          <DataList.Item>
            <DataList.Label>Status</DataList.Label>
            <DataList.Value>
              {booking.status === "cancelled" && booking.payment_status === "refund_pending" ? (
                (refundProblemText(events) ?? "Cancelled. The refund is being processed.")
              ) : (
                <Badge color={tripListBadgeColor(booking.status, booking.hold_expires_at, now)}>
                  {bookingStatusText(booking.status, booking.hold_expires_at, now)}
                </Badge>
              )}
            </DataList.Value>
          </DataList.Item>
          <DataList.Item>
            <DataList.Label>Payout</DataList.Label>
            <DataList.Value>{payoutText(booking)}</DataList.Value>
          </DataList.Item>
        </DataList.Root>
      </Card>

      {openConflicts.length > 0 ? (
        <Card size="2" mb="4" asChild>
          <section>
            <Heading as="h2" size="4" mb="2">
              Open conflicts
            </Heading>
            <Flex asChild direction="column" gap="3" p="0" m="0">
              <ul>
                {openConflicts.map((conflict) => {
                  const source = sourceLabel(conflict.source);
                  return (
                    <li key={conflict.id}>
                      <Callout.Root color="amber" mb="2">
                        <Callout.Text>{conflictText(conflict)}</Callout.Text>
                      </Callout.Root>
                      <Flex gap="2" wrap="wrap">
                        {canCancel(booking) ? (
                          <BookingActionForm
                            action={cancelAction}
                            label={cancelLabel}
                            destructive
                          />
                        ) : null}
                        <BookingActionForm
                          action={keepBookingAction.bind(null, booking.id, conflict.id, source)}
                          label={`Keep this booking (I will cancel on ${source})`}
                        />
                      </Flex>
                    </li>
                  );
                })}
              </ul>
            </Flex>
          </section>
        </Card>
      ) : null}

      {notices.length > 0 ? (
        <Card size="2" mb="4" asChild>
          <section>
            <Heading as="h2" size="4" mb="2">
              Payment notices
            </Heading>
            <Flex asChild direction="column" gap="2" p="0" m="0">
              <ul>
                {notices.map((notice) => (
                  <li key={notice.id}>
                    <Callout.Root color="amber">
                      <Callout.Text>{notice.text}</Callout.Text>
                    </Callout.Root>
                  </li>
                ))}
              </ul>
            </Flex>
          </section>
        </Card>
      ) : null}

      {isPaidOut(booking) ? (
        <Callout.Root color="gray" mb="3">
          <Callout.Text>
            This booking was already paid out to you. To cancel it, contact support.
          </Callout.Text>
        </Callout.Root>
      ) : null}
      {isRefundedOutsideApp(booking) ? (
        <Callout.Root color="gray" mb="3">
          <Callout.Text>{REFUNDED_OUTSIDE_APP_TEXT}</Callout.Text>
        </Callout.Root>
      ) : null}
      {openConflicts.length === 0 && canCancel(booking) ? (
        <Box mb="4">
          <BookingActionForm action={cancelAction} label={cancelLabel} destructive />
        </Box>
      ) : null}

      <Card size="2" asChild>
        <section>
          <Heading as="h2" size="4" mb="2">
            History
          </Heading>
          {events.length === 0 ? (
            <Text as="p" color="gray" size="2">
              No events yet.
            </Text>
          ) : (
            <ol>
              {events.map((event) => (
                <li key={event.id}>
                  <Text size="2">
                    {EVENT_TIME_FORMAT.format(new Date(event.created_at))} UTC: {eventText(event)}
                  </Text>
                </li>
              ))}
            </ol>
          )}
        </section>
      </Card>
    </main>
  );
}
