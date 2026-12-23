import { randomUUID } from "node:crypto";
import {
  Avatar,
  Box,
  Callout,
  Card,
  DataList,
  Flex,
  Grid,
  Heading,
  Link,
  Separator,
  Text,
} from "@radix-ui/themes";
import NextLink from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  BOOKING_LINK_INVALID_TEXT,
  NO_CANCELLATION_POLICY_TEXT,
  OWN_HOLD_LINK_TEXT,
  OWN_HOLD_TEXT,
  bookingReasonText,
  formatStayDate,
  parseBookingPage,
  parseStayQuery,
} from "@/lib/bookings";
import { bookingsEnabled } from "@/lib/env";
import { avatarLetter } from "@/lib/guest-chats";
import { notifyIcalSync } from "@/lib/ical-events";
import { bookPath, tripPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/unit-display";
import { isUuid } from "@/lib/uuid";
import { CaptureOnMount } from "@/app/analytics/capture-on-mount";
import { PageHeader } from "@/app/page-header";
import { payForStay } from "@/app/book/[unitId]/actions";
import { CalendarRecheck } from "@/app/book/[unitId]/calendar-recheck";
import { PayForm } from "@/app/book/[unitId]/pay-form";

type RefreshRow = { feed_id: string; source: string; slot: string; sync_version: number };

// The guest's booking page of a stay (issue #162): the nights and their prices, the total, the
// cancellation policy, then Pay or the reason the stay cannot be booked. Opening it asks for a
// sync of the unit's calendars (at most one per feed per minute), so a stale calendar is usually
// fresh again within a minute. A stay the guest already holds links to its trip page instead
// (issue #197).
export default async function BookPage({
  params,
  searchParams,
}: {
  params: Promise<{ unitId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!bookingsEnabled()) {
    notFound();
  }
  const { unitId } = await params;
  if (!isUuid(unitId)) {
    notFound();
  }
  const stay = parseStayQuery(await searchParams);
  if (!stay) {
    return (
      <main>
        <Callout.Root color="red">
          <Callout.Text>{BOOKING_LINK_INVALID_TEXT}</Callout.Text>
        </Callout.Root>
      </main>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent(bookPath(unitId, stay))}`);
  }

  const guest = await supabase.rpc("ensure_guest", { name: null });
  if (guest.error) {
    return failOnDbError(guest, "Could not create the guest profile");
  }

  // Fire the syncs; a failure here never breaks the page (the scheduler syncs anyway).
  const refresh = await supabase.rpc("request_booking_calendar_refresh", { unit_id: unitId });
  if (refresh.error) {
    console.error("[book] could not request a calendar refresh", {
      code: refresh.error.code ?? "unknown",
    });
  } else {
    await Promise.all(
      ((refresh.data ?? []) as RefreshRow[]).map((row) =>
        notifyIcalSync({
          feedId: row.feed_id,
          source: row.source,
          slot: row.slot,
          syncVersion: row.sync_version,
        }),
      ),
    );
  }

  const result = await supabase.rpc("booking_page", {
    unit_id: unitId,
    check_in: stay.from,
    check_out: stay.to,
    guests: stay.guests,
  });
  if (result.error?.code === "42501") {
    notFound();
  }
  if (result.error) {
    return failOnDbError(result, "Could not load the booking");
  }
  const page = parseBookingPage(result.data);
  if (!page) {
    throw new Error("Could not load the booking: unexpected result");
  }

  const { unit, quote } = page;
  const totalText = quote ? formatPrice(quote.total_cents, quote.currency) : null;

  // Analytics only: hosts opening their own unit are not guests, and a stay the guest already holds
  // was not checked again.
  const ownUnit = page.reason === "own_unit";

  const guestsLabel = stay.guests === 1 ? "1 guest" : `${stay.guests} guests`;

  // Two columns like a checkout: the trip and the policy on the left, a summary card with the
  // price and the Pay button on the right (stacked on a phone, card first).
  return (
    <main>
      {ownUnit ? null : (
        <CaptureOnMount event="booking_page_opened" properties={{ unit_id: unit.id }} />
      )}
      {ownUnit || page.own_hold_id ? null : (
        <CaptureOnMount
          key={`${stay.from}:${stay.to}:${stay.guests}:${page.bookable}`}
          event="availability_checked"
          properties={{ unit_id: unit.id, available: page.bookable }}
        />
      )}
      <PageHeader title="Confirm and pay" />
      <Grid
        columns={{ initial: "1", md: "3fr 2fr" }}
        gapX="8"
        gapY="5"
        areas={{ initial: '"summary" "trip"', md: '"trip summary"' }}
      >
        <Box gridArea="trip">
          <Flex asChild direction="column">
            <section>
              <Heading as="h2" size="5" mb="3">
                Your trip
              </Heading>
              <DataList.Root size="3">
                <DataList.Item>
                  <DataList.Label>Check-in</DataList.Label>
                  <DataList.Value>{formatStayDate(stay.from)}</DataList.Value>
                </DataList.Item>
                <DataList.Item>
                  <DataList.Label>Check-out</DataList.Label>
                  <DataList.Value>{formatStayDate(stay.to)}</DataList.Value>
                </DataList.Item>
                <DataList.Item>
                  <DataList.Label>Guests</DataList.Label>
                  <DataList.Value>{guestsLabel}</DataList.Value>
                </DataList.Item>
              </DataList.Root>
            </section>
          </Flex>
          <Separator size="4" my="5" />
          <Flex asChild direction="column">
            <section>
              <Heading as="h2" size="5" mb="2">
                Cancellation policy
              </Heading>
              <Text as="p" color="gray">
                {unit.cancellation_policy_text ?? NO_CANCELLATION_POLICY_TEXT}
              </Text>
            </section>
          </Flex>
        </Box>
        <Box gridArea="summary">
          <Box position="sticky" top="5">
            <Card size="3">
              <Flex gap="3" align="center">
                <Avatar radius="large" size="4" fallback={avatarLetter(unit.name)} />
                <Flex direction="column" minWidth="0">
                  <Text weight="bold" truncate>
                    {unit.name}
                  </Text>
                  <Text size="2" color="gray" truncate>
                    {unit.property_name}
                  </Text>
                </Flex>
              </Flex>
              {quote ? (
                <>
                  <Separator size="4" my="4" />
                  <Heading as="h2" size="4" mb="3">
                    Price details
                  </Heading>
                  <Flex
                    asChild
                    direction="column"
                    gap="2"
                    p="0"
                    m="0"
                    style={{ listStyle: "none" }}
                  >
                    <ul>
                      {quote.nightly.map((night) => (
                        <Flex asChild key={night.date} justify="between" gap="3">
                          <li>
                            <Text size="2" color="gray">
                              {`${formatStayDate(night.date)}${night.period ? ` (${night.period})` : ""}`}
                            </Text>
                            <Text size="2">{formatPrice(night.price_cents, quote.currency)}</Text>
                          </li>
                        </Flex>
                      ))}
                    </ul>
                  </Flex>
                  <Separator size="4" my="4" />
                  <Flex justify="between">
                    <Text weight="bold" size="4">
                      Total
                    </Text>
                    <Text weight="bold" size="4">
                      {totalText}
                    </Text>
                  </Flex>
                </>
              ) : null}
              <Box mt="4">
                {page.own_hold_id ? (
                  <>
                    <Text as="p">{OWN_HOLD_TEXT}</Text>
                    <Link asChild>
                      <NextLink href={tripPath(page.own_hold_id)}>{OWN_HOLD_LINK_TEXT}</NextLink>
                    </Link>
                  </>
                ) : page.bookable && totalText ? (
                  <>
                    <Callout.Root color="blue" size="1" mb="3">
                      <Callout.Text>{`Your dates are held for ${page.hold_minutes} minutes while you pay.`}</Callout.Text>
                    </Callout.Root>
                    <PayForm
                      action={payForStay.bind(null, unit.id)}
                      requestId={randomUUID()}
                      stay={stay}
                      totalText={totalText}
                    />
                  </>
                ) : (
                  <Callout.Root color="amber">
                    <Callout.Text>{bookingReasonText(page.reason)}</Callout.Text>
                  </Callout.Root>
                )}
                {page.reason === "calendar_not_confirmed" ? <CalendarRecheck /> : null}
              </Box>
            </Card>
          </Box>
        </Box>
      </Grid>
    </main>
  );
}
