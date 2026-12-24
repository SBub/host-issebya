import { Box, Callout, Heading, Text } from "@radix-ui/themes";
import {
  buildBusyMonths,
  CALENDAR_UNCONFIRMED_TEXT,
  formatCalendarUpdated,
} from "@/lib/busy-calendar";
import { MonthPager } from "@/app/stay/[unitId]/month-pager";

// The stay page's availability section: six months of busy days from the public calendar
// functions, loaded once on the server and paged two at a time by MonthPager.
export function BusyCalendar({
  today,
  busyDays,
  syncedAt,
  unconfirmed,
}: {
  today: string;
  busyDays: string[];
  syncedAt: string | null;
  unconfirmed: boolean;
}) {
  return (
    <section>
      <Heading as="h2" size="5" mb="3">
        Availability
      </Heading>
      <Text as="p" size="2" color="gray">
        Busy days are taken.
      </Text>
      {unconfirmed ? (
        <Callout.Root color="amber" size="1" my="2">
          <Callout.Text>{CALENDAR_UNCONFIRMED_TEXT}</Callout.Text>
        </Callout.Root>
      ) : null}
      {syncedAt ? (
        <Text as="p" size="2" color="gray">
          {`Calendar last updated ${formatCalendarUpdated(syncedAt)}`}
        </Text>
      ) : null}
      <Box mt="4">
        <MonthPager months={buildBusyMonths(today, busyDays)} />
      </Box>
    </section>
  );
}
