import { ICAL_FEED_SYNC_EVENT } from "@/ical/events";
import { describeFeedUrl } from "@/ical/feed-url";
import { type FetchResult, fetchFeed } from "@/ical/fetch-feed";
import {
  type FeedForSync,
  loadFeedForSync,
  markIcalUnchanged,
  recordIcalEmptyHold,
  recordIcalFetchFailure,
  syncBlockedDates,
} from "@/ical/ical-db";
import { type ParseResult, parseFeed, type SkipCounts } from "@/ical/parse-feed";
import { todayIn } from "@/lib/local-date";
import { contentHash, decideSync, type SyncDecision } from "@/ical/sync-decision";
import { inngest } from "@/lib/inngest";

// Syncs one feed: load, fetch, parse and decide in one step that returns only the decision and
// counts (never the raw body or the URL, which would land in Inngest's step state), then one step
// for the database call the decision names. Fetch and parse errors are never thrown: they become
// a failure with backoff. Anything else (database down) throws so Inngest retries.

export interface FeedSyncDeps {
  loadFeed: (feedId: string) => Promise<FeedForSync | null>;
  fetch: (url: string, etag: string | null) => Promise<FetchResult>;
  now: () => Date;
  syncBlockedDates: typeof syncBlockedDates;
  markIcalUnchanged: typeof markIcalUnchanged;
  recordIcalEmptyHold: typeof recordIcalEmptyHold;
  recordIcalFetchFailure: typeof recordIcalFetchFailure;
  // step.run in the function, a plain call in tests.
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  log: (line: string) => void;
}

const NO_SKIPS: SkipCounts = { recurring: 0, old: 0, cancelled: 0, noUid: 0, invalid: 0 };

type Checked =
  { gone: true } | { gone: false; feedLabel: string; decision: SyncDecision; skipped: SkipCounts };

export type FeedSyncResult =
  | { status: "skipped"; reason: "feed_gone" }
  | { status: "done"; action: SyncDecision["action"]; events: number };

async function checkFeed(feedId: string, deps: FeedSyncDeps): Promise<Checked> {
  const feed = await deps.loadFeed(feedId);
  if (!feed) {
    return { gone: true };
  }
  const fetched = await deps.fetch(feed.url, feed.etag);
  let hash: string | null = null;
  let parsed: ParseResult | null = null;
  if (fetched.kind === "ok") {
    hash = contentHash(fetched.body);
    const sameContent = hash === feed.contentHash;
    parsed = sameContent
      ? null
      : parseFeed(fetched.body, {
          timeZone: feed.timeZone,
          today: todayIn(feed.timeZone, deps.now()),
        });
  }
  const decision = decideSync({ feed, fetched, hash, parsed });
  return {
    gone: false,
    feedLabel: describeFeedUrl(feed.url),
    decision,
    skipped: parsed?.ok ? parsed.skipped : NO_SKIPS,
  };
}

async function applyDecision(feedId: string, decision: SyncDecision, deps: FeedSyncDeps) {
  switch (decision.action) {
    case "unchanged":
      return deps.markIcalUnchanged(feedId);
    case "empty_hold":
      return deps.recordIcalEmptyHold(feedId);
    case "failure":
      return deps.recordIcalFetchFailure(feedId, decision.message, decision.retryInMinutes);
    case "apply":
      return deps.syncBlockedDates(feedId, decision.events, decision.etag, decision.contentHash);
  }
}

export async function runFeedSync(feedId: string, deps: FeedSyncDeps): Promise<FeedSyncResult> {
  const checked = await deps.run("fetch-and-parse", () => checkFeed(feedId, deps));
  if (checked.gone) {
    return { status: "skipped", reason: "feed_gone" };
  }
  const { decision, feedLabel, skipped } = checked;
  await deps.run(`record-${decision.action}`, async () => {
    await applyDecision(feedId, decision, deps);
    return null;
  });
  const events = decision.action === "apply" ? decision.events.length : 0;
  deps.log(
    `[ical] ${feedLabel} ${decision.action} events=${events} recurring_ignored=${skipped.recurring} old_ignored=${skipped.old}`,
  );
  return { status: "done", action: decision.action, events };
}

function liveDeps(run: FeedSyncDeps["run"]): FeedSyncDeps {
  return {
    loadFeed: loadFeedForSync,
    fetch: (url, etag) => fetchFeed(url, { etag }),
    now: () => new Date(),
    syncBlockedDates,
    markIcalUnchanged,
    recordIcalEmptyHold,
    recordIcalFetchFailure,
    run,
    log: (line) => console.info(line),
  };
}

export const icalFeedSyncFunction = inngest.createFunction(
  {
    id: "ical-feed-sync",
    triggers: [{ event: ICAL_FEED_SYNC_EVENT }],
    // 50 feeds at once overall, 10 per platform so one slow platform cannot take every slot.
    concurrency: [{ limit: 50 }, { limit: 10, key: "event.data.source" }],
    retries: 2,
  },
  async ({ event, step }) => {
    const feedId = (event.data as { ical_feed_id?: unknown }).ical_feed_id;
    if (typeof feedId !== "string" || feedId.length === 0) {
      return { status: "skipped", reason: "invalid" } as const;
    }
    const run: FeedSyncDeps["run"] = (id, fn) => step.run(id, fn) as Promise<never>;
    return runFeedSync(feedId, liveDeps(run));
  },
);
