"use client";

import { Box, Flex, Grid, IconButton, Table, Text } from "@radix-ui/themes";
import { useState, useSyncExternalStore } from "react";
import {
  monthWindow,
  MONTHS_SHOWN_NARROW,
  MONTHS_SHOWN_WIDE,
  type CalendarMonth,
} from "@/lib/busy-calendar";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Radix Themes' sm breakpoint.
const WIDE_QUERY = "(min-width: 768px)";

function wideQuery(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(WIDE_QUERY)
    : null;
}

function subscribe(onChange: () => void): () => void {
  const query = wideQuery();
  if (!query) {
    return () => {};
  }
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isWide(): boolean {
  return wideQuery()?.matches ?? true;
}

function isWideOnServer(): boolean {
  return true;
}

function MonthTable({ month }: { month: CalendarMonth }) {
  return (
    <Table.Root size="1" variant="ghost">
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
  );
}

// Two of the loaded months at a time (one at phone width), paged with < and >. The months come
// from the server; paging fetches nothing.
export function MonthPager({ months }: { months: CalendarMonth[] }) {
  const wide = useSyncExternalStore(subscribe, isWide, isWideOnServer);
  const [start, setStart] = useState(0);
  const shown = wide ? MONTHS_SHOWN_WIDE : MONTHS_SHOWN_NARROW;
  const range = monthWindow(start, months.length, shown);
  const visible = months.slice(range.start, range.end);
  return (
    <Box>
      <Flex justify="between" align="center" mb="3">
        <IconButton
          type="button"
          variant="soft"
          aria-label="Previous month"
          disabled={!range.canPrev}
          onClick={() => setStart(range.start - 1)}
        >
          {"<"}
        </IconButton>
        <IconButton
          type="button"
          variant="soft"
          aria-label="Next month"
          disabled={!range.canNext}
          onClick={() => setStart(range.start + 1)}
        >
          {">"}
        </IconButton>
      </Flex>
      <Grid columns={{ initial: "1", sm: "2" }} gap="5">
        {visible.map((month, index) => (
          // Before hydration a phone shows only the first month too.
          <Box key={month.label} display={index > 0 ? { initial: "none", sm: "block" } : undefined}>
            <MonthTable month={month} />
          </Box>
        ))}
      </Grid>
    </Box>
  );
}
