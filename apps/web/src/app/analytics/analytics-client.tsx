"use client";

import { useEffect } from "react";
import { configureAnalytics } from "@/lib/analytics";
import type { AnalyticsConsent } from "@/lib/analytics-consent";

// Hands the server's key, choice and login to the analytics SDK. Renders nothing.
export function AnalyticsClient({
  posthogKey,
  posthogHost,
  consent,
  userId,
}: {
  posthogKey: string | null;
  posthogHost: string | null;
  consent: AnalyticsConsent | null;
  userId: string | null;
}) {
  // The SDK is an external system: it follows these values.
  useEffect(() => {
    configureAnalytics({
      config: posthogKey && posthogHost ? { key: posthogKey, host: posthogHost } : null,
      consent,
      userId,
    });
  }, [posthogKey, posthogHost, consent, userId]);
  return null;
}
