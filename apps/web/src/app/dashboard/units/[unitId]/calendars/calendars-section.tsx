import { Box, Button, Callout, Card, Flex, Heading, Strong, Table, Text } from "@radix-ui/themes";
import {
  type BlockedRange,
  ICAL_FEED_DEGRADED_TEXT,
  type IcalFeedRow,
  feedHost,
} from "@/lib/ical-feeds";
import { ICAL_SOURCE_LABELS } from "@/lib/ical-sources";
import {
  addIcalFeedAction,
  removeIcalFeedAction,
  rotateIcalExportTokenAction,
  syncIcalFeedNowAction,
} from "@/app/dashboard/units/[unitId]/calendars/actions";
import { ExportLink } from "@/app/dashboard/units/[unitId]/calendars/export-link";
import { IcalFeedForm } from "@/app/dashboard/units/[unitId]/calendars/ical-feed-form";

function formatTime(value: string | null, timeZone: string): string {
  if (!value) {
    return "Never";
  }
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function sourceLabel(source: BlockedRange["source"]): string {
  return source ? ICAL_SOURCE_LABELS[source] : "Removed calendar";
}

// The unit's linked external calendars and the next 90 days of dates they block. The feed URL
// is never shown: it may carry a private token of the other platform, so only its host is. Then
// the unit's own export link (our bookings, for the other platforms) and its rotation.
export function CalendarsSection({
  unitId,
  feeds,
  blocked,
  timeZone,
  exportUrl,
}: {
  unitId: string;
  feeds: IcalFeedRow[];
  blocked: BlockedRange[];
  timeZone: string;
  exportUrl: string;
}) {
  return (
    <Card size="3" mt="5" asChild>
      <section aria-labelledby="calendars-heading">
        <Heading as="h2" id="calendars-heading" size="5" mb="2">
          Calendars
        </Heading>
        <Text as="p" size="2" color="gray" mb="3">
          Link this unit&apos;s Airbnb, Booking.com or VRBO calendar (its iCal export link). Their
          busy dates are imported about every 15 minutes.
        </Text>
        <IcalFeedForm action={addIcalFeedAction.bind(null, unitId)} />
        <Box mt="4">
          {feeds.length === 0 ? (
            <Text as="p" color="gray" size="2">
              No calendar linked yet.
            </Text>
          ) : (
            <Flex asChild direction="column" gap="3" p="0" m="0">
              <ul>
                {feeds.map((feed) => (
                  <li key={feed.id}>
                    <Card variant="surface" size="2">
                      <Text as="p">
                        <Strong>{ICAL_SOURCE_LABELS[feed.source]}</Strong> ({feedHost(feed.url)})
                      </Text>
                      <Text as="p" size="2">
                        Last synced: {formatTime(feed.last_synced_at, timeZone)}
                      </Text>
                      <Text as="p" size="2">
                        Last error: {feed.last_error ?? "None"}
                      </Text>
                      {feed.degraded_since ? (
                        <Callout.Root color="amber" size="1" mt="2">
                          <Callout.Text>{ICAL_FEED_DEGRADED_TEXT}</Callout.Text>
                        </Callout.Root>
                      ) : null}
                      <Flex gap="2" mt="2" wrap="wrap">
                        <form action={syncIcalFeedNowAction.bind(null, unitId, feed.id)}>
                          <Button type="submit" size="1" variant="soft">
                            Sync now
                          </Button>
                        </form>
                        <form action={removeIcalFeedAction.bind(null, unitId, feed.id)}>
                          <Button type="submit" size="1" variant="soft" color="red">
                            Remove
                          </Button>
                        </form>
                      </Flex>
                    </Card>
                  </li>
                ))}
              </ul>
            </Flex>
          )}
        </Box>
        <Heading as="h3" size="3" mt="4" mb="2">
          Blocked dates (next 90 days)
        </Heading>
        {blocked.length === 0 ? (
          <Text as="p" color="gray" size="2">
            No blocked dates in the next 90 days.
          </Text>
        ) : (
          <Table.Root size="1" variant="surface">
            <Table.Body>
              {blocked.map((range, index) => (
                <Table.Row key={`${index}-${range.start_date}-${range.end_date}`}>
                  <Table.Cell>
                    {range.start_date} to {range.end_date} (checkout), {sourceLabel(range.source)}
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        )}
        <Heading as="h3" size="3" mt="4" mb="2">
          Export
        </Heading>
        <ExportLink url={exportUrl} />
        <Box mt="3">
          <details>
            <summary>
              <Text size="2">Make a new link</Text>
            </summary>
            <Text as="p" size="2" my="2">
              The current link stops working right away. Update it on every platform that uses it.
            </Text>
            <form action={rotateIcalExportTokenAction.bind(null, unitId)}>
              <Button type="submit" size="1" color="red" variant="soft">
                Yes, make a new link
              </Button>
            </form>
          </details>
        </Box>
      </section>
    </Card>
  );
}
