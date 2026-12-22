"use client";

import { IconButton } from "@radix-ui/themes";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { CSSProperties } from "react";

// Shared by the busy calendar (MonthPager) and the date range picker.

export const WEEKDAYS = [
  { short: "M", name: "Monday" },
  { short: "T", name: "Tuesday" },
  { short: "W", name: "Wednesday" },
  { short: "T", name: "Thursday" },
  { short: "F", name: "Friday" },
  { short: "S", name: "Saturday" },
  { short: "S", name: "Sunday" },
];

// The round < or > button that pages the months.
export function MonthNavButton({
  direction,
  disabled,
  onClick,
  style,
}: {
  direction: "prev" | "next";
  disabled: boolean;
  onClick: () => void;
  style?: CSSProperties;
}) {
  return (
    <IconButton
      type="button"
      variant="ghost"
      radius="full"
      aria-label={direction === "prev" ? "Previous month" : "Next month"}
      disabled={disabled}
      onClick={onClick}
      style={style}
    >
      {direction === "prev" ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
    </IconButton>
  );
}
