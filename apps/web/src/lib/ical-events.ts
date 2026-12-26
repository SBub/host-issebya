import { Inngest } from "inngest";

// LANDMINE: apps/guest-communication-agent/src/ical/events.ts receives this event with the same
// name, data shape and id rule (`ical-<feed_id>-<slot>`); change both together. The slot comes
// from the database (request_ical_sync), never from a JavaScript Date, so Sync now and the
// agent's scheduler build the same id for the same due time and Inngest drops the duplicate.
// sync_version (from request_ical_sync) is the fence the agent's onFailure records a failure with;
// it is not part of the id.
export const ICAL_FEED_SYNC_EVENT = "ical/feed.sync";

export type IcalFeedSyncEvent = {
  id: string;
  name: typeof ICAL_FEED_SYNC_EVENT;
  data: { ical_feed_id: string; source: string; sync_version: number };
};

// Built at call time so env is read per call and `next build` passes without env.
async function defaultSend(event: IcalFeedSyncEvent): Promise<unknown> {
  return new Inngest({ id: "host-issebya-web" }).send(event);
}

// Asks the agent to sync one feed now. A failed send is logged with the feed id only and
// swallowed: request_ical_sync already made the feed due, so the scheduler sends the same event
// at its next run, within 15 minutes.
export async function notifyIcalSync(
  request: { feedId: string; source: string; slot: string; syncVersion: number },
  send: (event: IcalFeedSyncEvent) => Promise<unknown> = defaultSend,
): Promise<void> {
  const event: IcalFeedSyncEvent = {
    id: `ical-${request.feedId}-${request.slot}`,
    name: ICAL_FEED_SYNC_EVENT,
    data: {
      ical_feed_id: request.feedId,
      source: request.source,
      sync_version: request.syncVersion,
    },
  };
  try {
    await send(event);
  } catch (err) {
    console.error("[ical-events] could not send the ical/feed.sync event", {
      ical_feed_id: request.feedId,
      error: err instanceof Error ? err.name : "unknown",
    });
  }
}
