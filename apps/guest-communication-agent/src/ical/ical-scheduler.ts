import { ICAL_FEED_SYNC_EVENT, type IcalFeedSyncData, icalSyncEventId } from "@/ical/events";
import { type ClaimedFeed, claimDueIcalFeeds } from "@/ical/ical-db";
import { inngest } from "@/lib/inngest";
import { anyDue, ReplayMiddleware, runWhenDue, scheduledTriggers } from "@/lib/scheduled";

// Every 15 minutes: claim the due feeds (FOR UPDATE SKIP LOCKED, next_sync_at moved 15 minutes
// ahead as a lease) and fan out one ical/feed.sync event per feed. The claim is a memoized step, so a
// retried run re-sends the same ids and Inngest drops them.

const CLAIM_BATCH_SIZE = 500;
const SEND_CHUNK_SIZE = 500;

export interface IcalFeedSyncEvent {
  id: string;
  name: typeof ICAL_FEED_SYNC_EVENT;
  data: IcalFeedSyncData;
}

export function toSyncEvents(rows: ClaimedFeed[]): IcalFeedSyncEvent[] {
  return rows.map((row) => ({
    id: icalSyncEventId(row.id, row.slot),
    name: ICAL_FEED_SYNC_EVENT,
    data: { ical_feed_id: row.id, source: row.source, sync_version: row.syncVersion },
  }));
}

export async function fanOutDueFeeds({
  claim,
  send,
}: {
  claim: () => Promise<ClaimedFeed[]>;
  send: (chunk: number, events: IcalFeedSyncEvent[]) => Promise<unknown>;
}): Promise<number> {
  const events = toSyncEvents(await claim());
  for (let start = 0; start < events.length; start += SEND_CHUNK_SIZE) {
    await send(start / SEND_CHUNK_SIZE, events.slice(start, start + SEND_CHUNK_SIZE));
  }
  return events.length;
}

export const icalSchedulerFunction = inngest.createFunction(
  {
    id: "ical-scheduler",
    triggers: scheduledTriggers("ical-scheduler", "*/15 * * * *"),
    middleware: [ReplayMiddleware],
  },
  async ({ step, isReplay }) =>
    runWhenDue({
      isReplay,
      isDue: () => anyDue("ical_feeds_due"),
      idle: { sent: 0 },
      work: async () => {
        const sent = await fanOutDueFeeds({
          claim: () => step.run("claim", () => claimDueIcalFeeds(CLAIM_BATCH_SIZE)),
          send: (chunk, events) => step.sendEvent(`fan-out-${chunk}`, events),
        });
        return { sent };
      },
    }),
);
