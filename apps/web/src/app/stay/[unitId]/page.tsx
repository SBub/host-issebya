import { Badge, Button, Callout, Card, Flex, Heading, Text } from "@radix-ui/themes";
import { notFound } from "next/navigation";
import { busyCalendarRange, isCalendarUnconfirmed, todayIn } from "@/lib/busy-calendar";
import { isOwnUnit } from "@/lib/profiles";
import { OWN_PROPERTY_TEXT, stayChatView } from "@/lib/stay-view";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { formatPrice, formatTime, guestsText, unitTypeLabel } from "@/lib/unit-display";
import { isUuid } from "@/lib/uuid";
import { PageHeader } from "@/app/page-header";
import { startChat } from "@/app/stay/[unitId]/actions";
import { BusyCalendar } from "@/app/stay/[unitId]/busy-calendar";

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
  const [busy, synced, degraded] = await Promise.all([
    supabase.rpc("public_busy_days", {
      unit_id: unit.id,
      from_date: range.from,
      to_date: range.to,
    }),
    supabase.rpc("public_calendar_synced_at", { unit_id: unit.id }),
    supabase.rpc("public_calendar_degraded", { unit_id: unit.id }),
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

  const view = stayChatView({ isOwnUnit: ownUnit, chatAvailable: unit.chat_available });

  return (
    <main>
      <PageHeader title={unit.property_name} description={unit.name} />
      <Card size="2" mb="4">
        <Flex direction="column" gap="1">
          <Text as="p">{`${unitTypeLabel(unit.type)}, ${guestsText(unit.max_guests)}`}</Text>
          <Text as="p" weight="bold">
            {`${unit.has_seasonal_prices ? "from " : ""}${formatPrice(unit.nightly_price_cents, unit.currency)} per night`}
          </Text>
          {unit.description ? <Text as="p">{unit.description}</Text> : null}
          {checkIn ? <Text as="p">{`Check-in from ${checkIn}`}</Text> : null}
          {checkOut ? <Text as="p">{`Check-out until ${checkOut}`}</Text> : null}
        </Flex>
      </Card>
      {unit.amenities.length > 0 ? (
        <Flex asChild direction="column" mb="4">
          <section>
            <Heading as="h2" size="4" mb="2">
              Amenities
            </Heading>
            <Flex asChild wrap="wrap" gap="2" p="0" m="0">
              <ul>
                {unit.amenities.map((amenity) => (
                  <li key={amenity}>
                    <Badge variant="soft" color="gray">
                      {amenity}
                    </Badge>
                  </li>
                ))}
              </ul>
            </Flex>
          </section>
        </Flex>
      ) : null}
      {unit.house_rules ? (
        <Flex asChild direction="column" mb="4">
          <section>
            <Heading as="h2" size="4" mb="2">
              House rules
            </Heading>
            <Text as="p">{unit.house_rules}</Text>
          </section>
        </Flex>
      ) : null}

      {view === "own" ? (
        <Callout.Root color="gray" mb="4">
          <Callout.Text>{OWN_PROPERTY_TEXT}</Callout.Text>
        </Callout.Root>
      ) : null}

      {view === "start" ? (
        <Flex asChild mb="4">
          <form action={startChat.bind(null, unit.id)}>
            <Button type="submit" size="3">
              Chat with us
            </Button>
          </form>
        </Flex>
      ) : null}

      <BusyCalendar
        today={today}
        busyDays={busyDays}
        syncedAt={syncedAt}
        unconfirmed={unconfirmed}
      />
    </main>
  );
}
