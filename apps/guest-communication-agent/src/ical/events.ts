// LANDMINE: apps/web/src/lib/ical-events.ts sends this event (Sync now) with the same name, data
// shape and id rule. Change both together. sync_version (the fence for the run's onFailure) is
// optional here only because events sent before it existed lack it.
export const ICAL_FEED_SYNC_EVENT = "ical/feed.sync";

export interface IcalFeedSyncData {
  ical_feed_id: string;
  source: string;
  sync_version?: number;
}

// LANDMINE: the slot always comes from the database (private.ical_sync_slot), never from a
// JavaScript Date. The scheduler and Sync now must build the same id for the same due time, so
// Inngest drops the second event instead of syncing a feed twice.
export function icalSyncEventId(feedId: string, slot: string): string {
  return `ical-${feedId}-${slot}`;
}
