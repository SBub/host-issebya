import { loadAnalyticsState } from "@/lib/analytics-consent-store";
import { posthogConfig } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";
import { AnalyticsClient } from "@/app/analytics/analytics-client";
import { ConsentBanner } from "@/app/analytics/consent-banner";

// Analytics for every page: the SDK settings, and the banner while there is no choice. Without a
// project key there is nothing to consent to, so nothing is read and no banner shows.
export async function AnalyticsRoot() {
  const config = posthogConfig();
  if (!config) {
    return <AnalyticsClient posthogKey={null} posthogHost={null} consent={null} userId={null} />;
  }
  const { consent, userId, askable } = await loadAnalyticsState(await createClient());
  return (
    <>
      <AnalyticsClient
        posthogKey={config.key}
        posthogHost={config.host}
        consent={consent}
        userId={userId}
      />
      {askable && consent === null ? <ConsentBanner /> : null}
    </>
  );
}
