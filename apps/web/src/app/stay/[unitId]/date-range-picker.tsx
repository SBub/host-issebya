"use client";

import { Box, Button, Flex, Grid, Popover, Text } from "@radix-ui/themes";
import { useState, type CSSProperties } from "react";
import { type CalendarDay, type CalendarMonth, monthWindow } from "@/lib/busy-calendar";
import { canCheckIn, canCheckOut, nightsBetween, pickDay } from "@/lib/date-range";
import { formatStayDate } from "@/lib/bookings";
import { MonthNavButton, WEEKDAYS } from "@/app/stay/[unitId]/calendar-parts";

type Range = { from: string; to: string };

function dayStyle(selected: boolean, inRange: boolean, enabled: boolean): CSSProperties {
  return {
    width: "100%",
    maxWidth: "44px",
    aspectRatio: "1 / 1",
    margin: "0 auto",
    padding: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    whiteSpace: "nowrap",
    border: "none",
    borderRadius: "var(--radius-3)",
    font: "inherit",
    fontSize: "var(--font-size-2)",
    cursor: enabled ? "pointer" : "default",
    background: selected ? "var(--accent-9)" : inRange ? "var(--accent-a3)" : "transparent",
    color: selected ? "var(--accent-contrast)" : enabled ? "var(--gray-12)" : "var(--gray-8)",
    textDecoration: !enabled && !selected ? "line-through" : undefined,
  };
}

function Month({
  month,
  range,
  busyDays,
  onPick,
}: {
  month: CalendarMonth;
  range: Range;
  busyDays: string[];
  onPick: (day: CalendarDay) => void;
}) {
  // Choosing the checkout, only valid checkouts (and free check-in days) are clickable.
  const choosingCheckout = range.from !== "" && range.to === "";
  return (
    <Box>
      <Text as="p" align="center" weight="medium" mb="3">
        {month.label}
      </Text>
      <Grid columns="repeat(7, minmax(0, 1fr))" gapY="1">
        {WEEKDAYS.map((weekday) => (
          <Text key={weekday.name} size="1" color="gray" align="center">
            {weekday.short}
          </Text>
        ))}
        {month.weeks.flat().map((day, index) => {
          if (!day) return <Box key={`blank-${index}`} />;
          const enabled = choosingCheckout
            ? canCheckOut(day.date, range.from, busyDays) || canCheckIn(day)
            : canCheckIn(day);
          const selected = day.date === range.from || day.date === range.to;
          const inRange =
            range.from !== "" && range.to !== "" && day.date > range.from && day.date < range.to;
          return (
            <button
              key={day.date}
              type="button"
              disabled={!enabled}
              aria-label={`${formatStayDate(day.date)}${enabled ? "" : " (not available)"}`}
              aria-pressed={selected}
              onClick={() => onPick(day)}
              style={dayStyle(selected, inRange, enabled)}
            >
              {day.day}
            </button>
          );
        })}
      </Grid>
    </Box>
  );
}

// Check-in and checkout boxes that open a two-month calendar. Busy and past days cannot be picked,
// and a checkout can never jump over a taken night (lib/date-range.ts).
export function DateRangePicker({
  months,
  busyDays,
  range,
  onChange,
}: {
  months: CalendarMonth[];
  busyDays: string[];
  range: Range;
  onChange: (range: Range) => void;
}) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(0);
  const window = monthWindow(start, months.length, 2);
  const visible = months.slice(window.start, window.end);
  const nights = range.from && range.to ? nightsBetween(range.from, range.to) : 0;

  const box = (label: string, value: string) => (
    <Flex direction="column" p="2" gap="1" style={{ flex: 1, minWidth: 0 }}>
      <Text size="1" weight="bold" style={{ textTransform: "uppercase", letterSpacing: "0.04em" }}>
        {label}
      </Text>
      <Text size="2" color={value ? undefined : "gray"} truncate>
        {value ? formatStayDate(value) : "Add date"}
      </Text>
    </Flex>
  );

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger>
        <button
          type="button"
          aria-label="Choose dates"
          style={{
            display: "flex",
            width: "100%",
            textAlign: "left",
            font: "inherit",
            color: "inherit",
            background: "transparent",
            border: "1px solid var(--gray-a7)",
            borderRadius: "var(--radius-3)",
            padding: 0,
            cursor: "pointer",
          }}
        >
          {box("Check-in", range.from)}
          <Box style={{ width: 1, background: "var(--gray-a7)" }} />
          {box("Checkout", range.to)}
        </button>
      </Popover.Trigger>
      <Popover.Content
        align="end"
        sideOffset={8}
        style={{ width: "min(640px, calc(100vw - 32px))" }}
      >
        <Flex justify="between" align="start" mb="4" gap="3">
          <Box>
            <Text as="p" size="5" weight="bold">
              {nights > 0
                ? `${nights} ${nights === 1 ? "night" : "nights"}`
                : range.from
                  ? "Select checkout date"
                  : "Select check-in date"}
            </Text>
            <Text as="p" size="2" color="gray">
              {range.from && range.to
                ? `${formatStayDate(range.from)} to ${formatStayDate(range.to)}`
                : "Crossed-out days are taken."}
            </Text>
          </Box>
          <Flex gap="2">
            <MonthNavButton
              direction="prev"
              disabled={!window.canPrev}
              onClick={() => setStart(window.start - 1)}
            />
            <MonthNavButton
              direction="next"
              disabled={!window.canNext}
              onClick={() => setStart(window.start + 1)}
            />
          </Flex>
        </Flex>
        <Grid columns={{ initial: "1", sm: "2" }} gap="6">
          {visible.map((month, index) => (
            <Box
              key={month.label}
              display={index > 0 ? { initial: "none", sm: "block" } : undefined}
            >
              <Month
                month={month}
                range={range}
                busyDays={busyDays}
                onPick={(day) => {
                  const next = pickDay(range, day, busyDays);
                  onChange(next);
                  if (next.from && next.to) setOpen(false);
                }}
              />
            </Box>
          ))}
        </Grid>
        <Flex justify="end" gap="3" mt="4">
          <Button
            type="button"
            size="2"
            variant="outline"
            color="gray"
            onClick={() => onChange({ from: "", to: "" })}
          >
            Clear dates
          </Button>
          <Button type="button" size="2" onClick={() => setOpen(false)}>
            Close
          </Button>
        </Flex>
      </Popover.Content>
    </Popover.Root>
  );
}
