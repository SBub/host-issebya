import {
  type BlockedRange,
  ICAL_FEED_DEGRADED_TEXT,
  type IcalFeedRow,
  feedHost,
} from "@/lib/ical-feeds";
import { ICAL_SOURCE_LABELS } from "@/lib/ical-sources";
import {
  addIcalFeedAction,
  removeIcalFeedAction,
  rotateIcalExportTokenAction,
  syncIcalFeedNowAction,
} from "@/app/dashboard/units/[unitId]/calendars/actions";
import { ExportLink } from "@/app/dashboard/units/[unitId]/calendars/export-link";
import { IcalFeedForm } from "@/app/dashboard/units/[unitId]/calendars/ical-feed-form";

function formatTime(value: string | null, timeZone: string): string {
  if (!value) {
    return "Never";
  }
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function sourceLabel(source: BlockedRange["source"]): string {
  return source ? ICAL_SOURCE_LABELS[source] : "Removed calendar";
}

// The unit's linked external calendars and the next 90 days of dates they block. The feed URL
// is never shown: it may carry a private token of the other platform, so only its host is. Then
// the unit's own export link (our bookings, for the other platforms) and its rotation.
export function CalendarsSection({
  unitId,
  feeds,
  blocked,
  timeZone,
  exportUrl,
}: {
  unitId: string;
  feeds: IcalFeedRow[];
  blocked: BlockedRange[];
  timeZone: string;
  exportUrl: string;
}) {
  return (
    <section aria-labelledby="calendars-heading">
      <h2 id="calendars-heading">Calendars</h2>
      <p>
        Link this unit&apos;s Airbnb, Booking.com or VRBO calendar (its iCal export link). Their
        busy dates are imported about every 15 minutes.
      </p>
      <IcalFeedForm action={addIcalFeedAction.bind(null, unitId)} />
      {feeds.length === 0 ? (
        <p>No calendar linked yet.</p>
      ) : (
        <ul>
          {feeds.map((feed) => (
            <li key={feed.id}>
              <p>
                <strong>{ICAL_SOURCE_LABELS[feed.source]}</strong> ({feedHost(feed.url)})
              </p>
              <p>Last synced: {formatTime(feed.last_synced_at, timeZone)}</p>
              <p>Last error: {feed.last_error ?? "None"}</p>
              {feed.degraded_since ? <p>{ICAL_FEED_DEGRADED_TEXT}</p> : null}
              <form action={syncIcalFeedNowAction.bind(null, unitId, feed.id)}>
                <button type="submit">Sync now</button>
              </form>
              <form action={removeIcalFeedAction.bind(null, unitId, feed.id)}>
                <button type="submit">Remove</button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <h3>Blocked dates (next 90 days)</h3>
      {blocked.length === 0 ? (
        <p>No blocked dates in the next 90 days.</p>
      ) : (
        <ul>
          {blocked.map((range, index) => (
            <li key={`${index}-${range.start_date}-${range.end_date}`}>
              {range.start_date} to {range.end_date} (checkout), {sourceLabel(range.source)}
            </li>
          ))}
        </ul>
      )}
      <h3>Export</h3>
      <ExportLink url={exportUrl} />
      <details>
        <summary>Make a new link</summary>
        <p>The current link stops working right away. Update it on every platform that uses it.</p>
        <form action={rotateIcalExportTokenAction.bind(null, unitId)}>
          <button type="submit">Yes, make a new link</button>
        </form>
      </details>
    </section>
  );
}
