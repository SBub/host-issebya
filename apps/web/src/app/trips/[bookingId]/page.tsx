import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  DataList,
  Flex,
  Grid,
  Heading,
  Separator,
  Text,
} from "@radix-ui/themes";
import { CircleCheck, CircleX, Clock, Home, MessageCircle } from "lucide-react";
import NextLink from "next/link";
import type { ReactNode } from "react";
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
  confirmed: "Your booking is confirmed",
  expired: "This hold has expired",
  cancelled: "This booking was cancelled",
};

// A quiet status line above the title: an icon and a sentence in the state's colour.
const STATUS_COLOR: Record<Exclude<TripView, "held">, string> = {
  waiting: "var(--amber-11)",
  confirmed: "var(--green-11)",
  expired: "var(--gray-11)",
  cancelled: "var(--red-11)",
};

const STATUS_ICON: Record<Exclude<TripView, "held">, ReactNode> = {
  waiting: <Clock size={18} aria-hidden="true" />,
  confirmed: <CircleCheck size={18} aria-hidden="true" />,
  expired: <Clock size={18} aria-hidden="true" />,
  cancelled: <CircleX size={18} aria-hidden="true" />,
};

// One line under the total for each state that is not a hold.
const PAYMENT_NOTE: Record<Exclude<TripView, "held">, string> = {
  waiting: "Stripe is confirming your payment. This page updates by itself.",
  confirmed: "Paid by card. A confirmation email is on its way.",
  expired: "The hold expired before payment. You were not charged.",
  cancelled: "This booking was cancelled. Any payment is refunded in full.",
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

  const nightsText = booking.nights === 1 ? "1 night" : `${booking.nights} nights`;
  const guestsText = booking.guests_count === 1 ? "1 guest" : `${booking.guests_count} guests`;
  const stayHref = `/stay/${booking.property_unit_id}`;

  // What the guest should look at first: the status next to the title, then the stay on the left
  // and the payment card (total, Pay now while held) on the right.
  return (
    <main>
      <Flex direction="column" gap="2" mb="5">
        {view === "held" ? null : (
          <Flex role="status" align="center" gap="2" style={{ color: STATUS_COLOR[view] }}>
            {STATUS_ICON[view]}
            <Text size="3" weight="medium">
              {STATE_TEXT[view]}
            </Text>
          </Flex>
        )}
        <PageHeader title={booking.unit_name} description={`${nightsText} · ${guestsText}`} />
      </Flex>
      <Grid
        columns={{ initial: "1", md: "3fr 2fr" }}
        gapX="8"
        gapY="5"
        areas={{ initial: '"stay" "payment"', md: '"stay payment"' }}
      >
        <Box gridArea="stay">
          <Heading as="h2" size="5" mb="3">
            Your stay
          </Heading>
          <DataList.Root size="3">
            <DataList.Item>
              <DataList.Label>Check-in</DataList.Label>
              <DataList.Value>{formatStayDate(booking.start_date)}</DataList.Value>
            </DataList.Item>
            <DataList.Item>
              <DataList.Label>Check-out</DataList.Label>
              <DataList.Value>{formatStayDate(booking.end_date)}</DataList.Value>
            </DataList.Item>
            <DataList.Item>
              <DataList.Label>Guests</DataList.Label>
              <DataList.Value>{guestsText}</DataList.Value>
            </DataList.Item>
            <DataList.Item>
              <DataList.Label>Booking reference</DataList.Label>
              <DataList.Value>
                <Text style={{ fontFamily: "var(--code-font-family)" }}>
                  {booking.booking_id.slice(0, 8).toUpperCase()}
                </Text>
              </DataList.Value>
            </DataList.Item>
          </DataList.Root>
          <Separator size="4" my="5" />
          <Flex gap="3" wrap="wrap">
            <Button asChild variant="soft">
              <NextLink href={stayHref}>
                <Home size={16} aria-hidden="true" />
                View listing
              </NextLink>
            </Button>
            <Button asChild variant="soft">
              <NextLink href="/chats">
                <MessageCircle size={16} aria-hidden="true" />
                Messages
              </NextLink>
            </Button>
          </Flex>
        </Box>
        <Box gridArea="payment">
          <Card size="3">
            <Heading as="h2" size="4" mb="3">
              Payment
            </Heading>
            <Flex justify="between" align="baseline">
              <Text weight="bold" size="4">
                Total
              </Text>
              <Text weight="bold" size="4">
                {totalText}
              </Text>
            </Flex>
            <Box mt="4">
              {view === "held" && booking.hold_expires_at && isPayNowOpen(booking, now) ? (
                <>
                  <Callout.Root color="blue" size="1" mb="3">
                    <Callout.Text>{`Your dates are held until ${formatHoldUntil(booking.hold_expires_at, booking.timezone)}`}</Callout.Text>
                  </Callout.Root>
                  <PayNowForm
                    action={payNow.bind(null, booking.booking_id)}
                    totalText={totalText}
                  />
                </>
              ) : view === "held" && booking.hold_expires_at ? (
                <Callout.Root color="gray" role="status">
                  <Callout.Text>
                    {paymentWindowClosedText(
                      formatHoldUntil(booking.hold_expires_at, booking.timezone),
                    )}
                  </Callout.Text>
                </Callout.Root>
              ) : (
                <Text as="p" size="2" color="gray">
                  {view === "held" ? null : PAYMENT_NOTE[view]}
                </Text>
              )}
            </Box>
          </Card>
        </Box>
      </Grid>
      {booking.status === "hold" ? <HoldRefresh /> : null}
    </main>
  );
}
