"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export const HOLD_REFRESH_MS = 5_000;

// While a booking is on hold, reloads the server page every 5 seconds so the guest sees the
// payment confirmation (or the hold's end) without pressing anything. Stops on unmount.
export function HoldRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), HOLD_REFRESH_MS);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
