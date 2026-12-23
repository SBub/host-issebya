"use client";

import { Box, Grid, Text } from "@radix-ui/themes";
import type { CSSProperties, ReactNode } from "react";
import { useState, useSyncExternalStore } from "react";
import {
  monthWindow,
  MONTHS_SHOWN_NARROW,
  MONTHS_SHOWN_WIDE,
  type CalendarMonth,
} from "@/lib/busy-calendar";
import { MonthNavButton, WEEKDAYS } from "@/app/stay/[unitId]/calendar-parts";

const CELL: CSSProperties = {
  textAlign: "center",
  padding: "var(--space-2) 0",
  fontSize: "var(--font-size-2)",
};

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

// A fixed-layout table: seven equal columns that always fit the column width.
function MonthTable({ month, nav }: { month: CalendarMonth; nav?: ReactNode }) {
  return (
    <table style={{ width: "100%", tableLayout: "fixed", borderCollapse: "collapse" }}>
      <caption style={{ position: "relative", paddingBottom: "var(--space-3)" }}>
        <Text weight="medium" size="3">
          {month.label}
        </Text>
        {nav}
      </caption>
      <thead>
        <tr>
          {WEEKDAYS.map((weekday) => (
            <th key={weekday.name} scope="col" abbr={weekday.name} style={CELL}>
              <Text size="1" color="gray" weight="medium">
                {weekday.short}
              </Text>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {month.weeks.map((week) => (
          <tr key={week.find((cell) => cell !== null)?.date}>
            {week.map((cell, index) =>
              cell === null ? (
                <td key={`blank-${index}`} style={CELL} />
              ) : (
                <td
                  key={cell.date}
                  style={CELL}
                  data-busy={cell.busy ? "true" : undefined}
                  data-past={cell.past ? "true" : undefined}
                  aria-label={cell.busy ? `${cell.date} busy` : cell.date}
                >
                  {cell.busy ? (
                    <s style={{ color: "var(--gray-9)" }}>{cell.day}</s>
                  ) : cell.past ? (
                    <Text color="gray">{cell.day}</Text>
                  ) : (
                    cell.day
                  )}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const NAV_BUTTON: CSSProperties = { position: "absolute", top: "-4px" };

// Two of the loaded months at a time (one at phone width), paged with < and >. The months come
// from the server; paging fetches nothing.
export function MonthPager({ months }: { months: CalendarMonth[] }) {
  const wide = useSyncExternalStore(subscribe, isWide, isWideOnServer);
  const [start, setStart] = useState(0);
  const shown = wide ? MONTHS_SHOWN_WIDE : MONTHS_SHOWN_NARROW;
  const range = monthWindow(start, months.length, shown);
  const visible = months.slice(range.start, range.end);
  const prev = (
    <MonthNavButton
      direction="prev"
      disabled={!range.canPrev}
      onClick={() => setStart(range.start - 1)}
      style={{ ...NAV_BUTTON, left: 0 }}
    />
  );
  const next = (
    <MonthNavButton
      direction="next"
      disabled={!range.canNext}
      onClick={() => setStart(range.start + 1)}
      style={{ ...NAV_BUTTON, right: 0 }}
    />
  );
  return (
    <Grid columns={{ initial: "1", sm: "2" }} gap="6">
      {visible.map((month, index) => (
        // Before hydration a phone shows only the first month too.
        <Box key={month.label} display={index > 0 ? { initial: "none", sm: "block" } : undefined}>
          <MonthTable
            month={month}
            nav={
              <>
                {index === 0 ? prev : null}
                {index === visible.length - 1 || !wide ? next : null}
              </>
            }
          />
        </Box>
      ))}
    </Grid>
  );
}
