"use client";

import { Text } from "@radix-ui/themes";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CALENDAR_GAVE_UP_TEXT } from "@/lib/bookings";

export const RECHECK_INTERVAL_MS = 10_000;
export const RECHECK_LIMIT = 12;

// While the host's calendars are not confirmed, reloads the server page every 10 seconds (the
// page open already asked for a sync); after 12 reloads (2 minutes) it gives up with a sentence.
export function CalendarRecheck() {
  const router = useRouter();
  const [count, setCount] = useState(0);
  const gaveUp = count >= RECHECK_LIMIT;

  useEffect(() => {
    if (gaveUp) {
      return;
    }
    const timer = setTimeout(() => {
      router.refresh();
      setCount((n) => n + 1);
    }, RECHECK_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [router, count, gaveUp]);

  return gaveUp ? (
    <Text as="p" role="status" color="gray">
      {CALENDAR_GAVE_UP_TEXT}
    </Text>
  ) : null;
}
