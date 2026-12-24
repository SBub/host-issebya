import { Box, Button, Callout, Flex, Grid, Heading, Separator, Text } from "@radix-ui/themes";
import { notFound } from "next/navigation";
import { Clock, Home, LogOut, Users } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { bookingsEnabled, supabaseEnv } from "@/lib/env";
import {
  buildBusyMonths,
  busyCalendarRange,
  isCalendarUnconfirmed,
  todayIn,
} from "@/lib/busy-calendar";
import { isOwnUnit } from "@/lib/profiles";
import { OWN_PROPERTY_TEXT, showBookingCard, stayChatView } from "@/lib/stay-view";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { formatTime, guestsText, nightlyPriceText, unitTypeLabel } from "@/lib/unit-display";
import { type UnitPhotoRow, publicPhotos } from "@/lib/unit-photos";
import { isUuid } from "@/lib/uuid";
import { CaptureOnMount } from "@/app/analytics/capture-on-mount";
import { PageHeader } from "@/app/page-header";
import { AmenitiesSection } from "@/app/stay/[unitId]/amenities-section";
import { BookingCard } from "@/app/stay/[unitId]/booking-card";
import { BusyCalendar } from "@/app/stay/[unitId]/busy-calendar";
import { ClampedText } from "@/app/stay/[unitId]/clamped-text";
import { PhotoGrid } from "@/app/stay/[unitId]/photo-grid";
import { StayChatPanel } from "@/app/stay/[unitId]/stay-chat-panel";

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
  const priceText = `${nightlyPriceText(unit)} per night`;

  const view = stayChatView({ isOwnUnit: ownUnit, chatAvailable: unit.chat_available });
  const bookingCard = showBookingCard({ bookingsEnabled: bookingsEnabled(), isOwnUnit: ownUnit });

  const aside = bookingCard ? (
    <BookingCard
      unitId={unit.id}
      today={today}
      maxGuests={unit.max_guests}
      priceText={priceText}
      months={buildBusyMonths(today, busyDays)}
      busyDays={busyDays}
    />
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
      {ownUnit ? null : <CaptureOnMount event="unit_viewed" properties={{ unit_id: unit.id }} />}
      <PageHeader title={unit.name} description={unit.property_name} />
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
          {bookingCard ? null : (
            <Text as="p" size="6" weight="bold" mb="4">
              {priceText}
            </Text>
          )}
          <Grid columns={{ initial: "2", sm: "4" }} gap="3">
            <SummaryFact icon={<Home size={20} />} label="Type" value={unitTypeLabel(unit.type)} />
            <SummaryFact
              icon={<Users size={20} />}
              label="Guests"
              value={guestsText(unit.max_guests)}
            />
            {checkIn ? (
              <SummaryFact icon={<Clock size={20} />} label="Check-in" value={`from ${checkIn}`} />
            ) : null}
            {checkOut ? (
              <SummaryFact
                icon={<LogOut size={20} />}
                label="Check-out"
                value={`until ${checkOut}`}
              />
            ) : null}
          </Grid>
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
      {view === "start" ? <StayChatPanel unitId={unit.id} unitName={unit.name} /> : null}
    </main>
  );
}

// One fact of the summary row: an icon, a small gray label and the value.
function SummaryFact({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <Flex
      direction="column"
      gap="1"
      p="3"
      style={{ border: "1px solid var(--gray-a5)", borderRadius: "var(--radius-4)" }}
    >
      <Box style={{ color: "var(--gray-11)" }} aria-hidden="true">
        {icon}
      </Box>
      <Text size="1" color="gray">
        {label}
      </Text>
      <Text size="3" weight="medium">
        {value}
      </Text>
    </Flex>
  );
}
