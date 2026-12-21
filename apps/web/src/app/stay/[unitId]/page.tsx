import { Box, Button, Callout, Flex, Grid, Heading, Separator, Text } from "@radix-ui/themes";
import { notFound } from "next/navigation";
import { Fragment, type ReactNode } from "react";
import { bookingsEnabled, supabaseEnv } from "@/lib/env";
import { busyCalendarRange, isCalendarUnconfirmed, todayIn } from "@/lib/busy-calendar";
import { isOwnUnit } from "@/lib/profiles";
import { OWN_PROPERTY_TEXT, showBookingCard, stayChatView } from "@/lib/stay-view";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { formatPrice, formatTime, guestsText, unitTypeLabel } from "@/lib/unit-display";
import { type UnitPhotoRow, publicPhotos } from "@/lib/unit-photos";
import { isUuid } from "@/lib/uuid";
import { PageHeader } from "@/app/page-header";
import { startChat } from "@/app/stay/[unitId]/actions";
import { AmenitiesSection } from "@/app/stay/[unitId]/amenities-section";
import { BookingCard } from "@/app/stay/[unitId]/booking-card";
import { BusyCalendar } from "@/app/stay/[unitId]/busy-calendar";
import { ClampedText } from "@/app/stay/[unitId]/clamped-text";
import { PhotoGrid } from "@/app/stay/[unitId]/photo-grid";

type PublicUnit = {
  id: string;
  name: string;
  property_id: string;
  property_name: string;
  chat_available: boolean;
  type: string;
  description: string | null;
  max_guests: number;
  nightly_price_cents: number;
  currency: string;
  check_in_time: string | null;
  check_out_time: string | null;
  amenities: string[];
  house_rules: string | null;
  timezone: string;
  has_calendar_feeds: boolean;
  has_seasonal_prices: boolean;
};

export default async function StayPage({ params }: { params: Promise<{ unitId: string }> }) {
  const { unitId } = await params;
  if (!isUuid(unitId)) {
    notFound();
  }

  const supabase = await createClient();
  const { data: units, error, status } = await supabase.rpc("get_public_unit", { unit_id: unitId });
  if (error) {
    return failOnDbError({ status, error }, "Could not load the unit");
  }
  const unit = (units as PublicUnit[] | null)?.[0];
  if (!unit) {
    notFound();
  }

  // Dates only (public_busy_days) and one timestamp, for every visitor.
  const now = new Date();
  const today = todayIn(unit.timezone, now);
  const range = busyCalendarRange(today);
  const [busy, synced, degraded, photoRows] = await Promise.all([
    supabase.rpc("public_busy_days", {
      unit_id: unit.id,
      from_date: range.from,
      to_date: range.to,
    }),
    supabase.rpc("public_calendar_synced_at", { unit_id: unit.id }),
    supabase.rpc("public_calendar_degraded", { unit_id: unit.id }),
    supabase.rpc("get_public_unit_photos", { unit_id: unit.id }),
  ]);
  if (busy.error) {
    return failOnDbError({ status: busy.status, error: busy.error }, "Could not load the calendar");
  }
  if (synced.error) {
    return failOnDbError(
      { status: synced.status, error: synced.error },
      "Could not load the calendar",
    );
  }
  if (degraded.error) {
    return failOnDbError(
      { status: degraded.status, error: degraded.error },
      "Could not load the calendar",
    );
  }
  if (photoRows.error) {
    return failOnDbError(
      { status: photoRows.status, error: photoRows.error },
      "Could not load the photos",
    );
  }
  const photoData = (photoRows.data ?? []) as UnitPhotoRow[];
  // The env is read only when there is a photo to link to.
  const photos = photoData.length > 0 ? publicPhotos(photoData, supabaseEnv().url, unit.name) : [];
  const busyDays = ((busy.data ?? []) as { day: string }[]).map((row) => row.day);
  const syncedAt = (synced.data as string | null) ?? null;
  const unconfirmed = isCalendarUnconfirmed({
    hasFeeds: unit.has_calendar_feeds,
    syncedAt,
    degraded: degraded.data === true,
    now,
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Members of the unit's tenant never chat on it. The guest's thread lives on /chats, so this
  // page reads no conversation or message.
  const ownUnit = user ? await isOwnUnit(supabase, unit.id) : false;

  const checkIn = formatTime(unit.check_in_time);
  const checkOut = formatTime(unit.check_out_time);
  const priceText = `${unit.has_seasonal_prices ? "from " : ""}${formatPrice(unit.nightly_price_cents, unit.currency)} per night`;

  const view = stayChatView({ isOwnUnit: ownUnit, chatAvailable: unit.chat_available });
  const bookingCard = showBookingCard({ bookingsEnabled: bookingsEnabled(), isOwnUnit: ownUnit });

  const chatForm = (
    <form action={startChat.bind(null, unit.id)}>
      <Button type="submit" size="3">
        Chat with us
      </Button>
    </form>
  );

  // With the booking card in the right column, "Chat with us" moves up to the header.
  const aside = bookingCard ? (
    <BookingCard unitId={unit.id} today={today} maxGuests={unit.max_guests} priceText={priceText} />
  ) : view === "start" ? (
    chatForm
  ) : view === "own" ? (
    <Callout.Root color="gray">
      <Callout.Text>{OWN_PROPERTY_TEXT}</Callout.Text>
    </Callout.Root>
  ) : null;

  const sections: { key: string; node: ReactNode }[] = [];
  if (unit.description) {
    sections.push({
      key: "about",
      node: (
        <section>
          <Heading as="h2" size="5" mb="3">
            About this place
          </Heading>
          <ClampedText text={unit.description} id="stay-description" />
        </section>
      ),
    });
  }
  if (unit.amenities.length > 0) {
    sections.push({ key: "amenities", node: <AmenitiesSection amenities={unit.amenities} /> });
  }
  if (unit.house_rules) {
    sections.push({
      key: "rules",
      node: (
        <section>
          <Heading as="h2" size="5" mb="3">
            House rules
          </Heading>
          <ClampedText text={unit.house_rules} id="stay-house-rules" />
        </section>
      ),
    });
  }
  sections.push({
    key: "calendar",
    node: (
      <BusyCalendar
        today={today}
        busyDays={busyDays}
        syncedAt={syncedAt}
        unconfirmed={unconfirmed}
      />
    ),
  });

  return (
    <main>
      <Flex justify="between" align="start" gap="3" wrap="wrap">
        <PageHeader title={unit.name} description={unit.property_name} />
        {bookingCard && view === "start" ? chatForm : null}
      </Flex>
      <PhotoGrid photos={photos} />
      {/* DOM order summary, aside, details: on a phone the card follows the summary. */}
      <Grid
        columns={{ initial: "1", md: "2fr 1fr" }}
        gapX="8"
        gapY="5"
        areas={{
          initial: aside ? '"summary" "aside" "details"' : '"summary" "details"',
          md: '"summary aside" "details aside"',
        }}
      >
        <Box gridArea="summary">
          <Flex direction="column" gap="1">
            <Text size="3">{`${unitTypeLabel(unit.type)}, ${guestsText(unit.max_guests)}`}</Text>
            {checkIn || checkOut ? (
              <Flex gap="3" wrap="wrap">
                {checkIn ? <Text size="3">{`Check-in from ${checkIn}`}</Text> : null}
                {checkOut ? <Text size="3">{`Check-out until ${checkOut}`}</Text> : null}
              </Flex>
            ) : null}
            <Text size="3" weight="bold">
              {priceText}
            </Text>
          </Flex>
        </Box>
        {aside ? (
          <Box gridArea="aside">
            <Box position="sticky" top="5">
              {aside}
            </Box>
          </Box>
        ) : null}
        <Box gridArea="details" minWidth="0">
          {sections.map((section, index) => (
            <Fragment key={section.key}>
              {index > 0 ? <Separator size="4" my="6" /> : null}
              {section.node}
            </Fragment>
          ))}
        </Box>
      </Grid>
    </main>
  );
}
