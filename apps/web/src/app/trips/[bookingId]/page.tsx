import { Badge, Callout, Card, Flex, Text } from "@radix-ui/themes";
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
import { TRIP_VIEW_BADGE_COLOR } from "@/lib/trip-badges";
import { formatPrice } from "@/lib/unit-display";
import { isUuid } from "@/lib/uuid";
import { PageHeader } from "@/app/page-header";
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
      <PageHeader title={booking.unit_name} />
      <Card size="2" mb="4">
        <Flex direction="column" gap="1">
          <Text as="p">{`Check-in ${formatStayDate(booking.start_date)}, check-out ${formatStayDate(booking.end_date)}`}</Text>
          <Text as="p">
            {booking.guests_count === 1 ? "1 guest" : `${booking.guests_count} guests`}
          </Text>
          <Text as="p" weight="bold" size="4">{`Total ${totalText}`}</Text>
        </Flex>
      </Card>
      {view === "held" && booking.hold_expires_at && isPayNowOpen(booking, now) ? (
        <>
          <Callout.Root color="blue" mb="3">
            <Callout.Text>{`Your dates are held until ${formatHoldUntil(booking.hold_expires_at, booking.timezone)}`}</Callout.Text>
          </Callout.Root>
          <PayNowForm action={payNow.bind(null, booking.booking_id)} totalText={totalText} />
        </>
      ) : view === "held" && booking.hold_expires_at ? (
        <Callout.Root color="gray" role="status">
          <Callout.Text>
            {paymentWindowClosedText(formatHoldUntil(booking.hold_expires_at, booking.timezone))}
          </Callout.Text>
        </Callout.Root>
      ) : view === "held" ? null : (
        <Text as="p" role="status">
          <Badge size="2" color={TRIP_VIEW_BADGE_COLOR[view]}>
            {STATE_TEXT[view]}
          </Badge>
        </Text>
      )}
      {booking.status === "hold" ? <HoldRefresh /> : null}
    </main>
  );
}
