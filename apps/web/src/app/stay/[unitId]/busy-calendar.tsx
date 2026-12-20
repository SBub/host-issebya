import { Grid, Heading, Table, Text } from "@radix-ui/themes";
import {
  buildBusyMonths,
  CALENDAR_UNCONFIRMED_TEXT,
  formatCalendarUpdated,
} from "@/lib/busy-calendar";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Six months of busy days under the chat, from the public calendar functions only.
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
  const months = buildBusyMonths(today, busyDays);
  return (
    <section>
      <Heading as="h2" size="4" mb="2">
        Availability
      </Heading>
      <Text as="p" size="2" color="gray">
        Busy days are taken.
      </Text>
      {unconfirmed ? (
        <Text as="p" size="2" color="amber">
          {CALENDAR_UNCONFIRMED_TEXT}
        </Text>
      ) : null}
      {syncedAt ? (
        <Text as="p" size="2" color="gray">
          {`Calendar last updated ${formatCalendarUpdated(syncedAt)}`}
        </Text>
      ) : null}
      <Grid columns={{ initial: "1", sm: "2", md: "3" }} gap="4" mt="3">
        {months.map((month) => (
          <Table.Root key={month.label} size="1" variant="ghost">
            <caption>{month.label}</caption>
            <Table.Header>
              <Table.Row>
                {WEEKDAYS.map((weekday) => (
                  <Table.ColumnHeaderCell key={weekday} scope="col" justify="center">
                    {weekday}
                  </Table.ColumnHeaderCell>
                ))}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {month.weeks.map((week) => (
                <Table.Row key={week.find((cell) => cell !== null)?.date}>
                  {week.map((cell, index) =>
                    cell === null ? (
                      <Table.Cell key={`blank-${index}`} />
                    ) : (
                      <Table.Cell
                        key={cell.date}
                        justify="center"
                        data-busy={cell.busy ? "true" : undefined}
                        data-past={cell.past ? "true" : undefined}
                        aria-label={cell.busy ? `${cell.date} busy` : cell.date}
                      >
                        {cell.busy ? (
                          <s>{cell.day}</s>
                        ) : cell.past ? (
                          <Text color="gray">{cell.day}</Text>
                        ) : (
                          cell.day
                        )}
                      </Table.Cell>
                    ),
                  )}
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        ))}
      </Grid>
    </section>
  );
}
