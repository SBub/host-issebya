"use client";

import { useEffect, useRef } from "react";
import { capture, type AnalyticsCapture } from "@/lib/analytics";

// Captures one event when a server page shows it. Give it a key to count again when what it stands
// for changes. clearParam removes that query parameter from the address, so a reload does not count
// a create twice. Renders nothing.
export function CaptureOnMount({
  clearParam,
  ...item
}: AnalyticsCapture & { clearParam?: string }) {
  const captured = useRef(false);

  // Analytics and the address bar are external systems. Strict Mode runs effects twice: the ref
  // keeps this to one event per mount.
  useEffect(() => {
    if (captured.current) {
      return;
    }
    captured.current = true;
    if (item.properties) {
      capture(item.event, item.properties);
    } else {
      capture(item.event);
    }
    if (clearParam) {
      const url = new URL(window.location.href);
      url.searchParams.delete(clearParam);
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  });

  return null;
}
