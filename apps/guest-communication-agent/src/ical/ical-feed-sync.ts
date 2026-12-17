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
import {
  contentHash,
  decideSync,
  failureBackoffMinutes,
  type SyncDecision,
} from "@/ical/sync-decision";
import { inngest } from "@/lib/inngest";

// Syncs one feed: load, fetch, parse and decide in one step that returns only the decision and
// counts (never the raw body or the URL, which would land in Inngest's step state), then one step
// for the database call the decision names. Fetch and parse errors are never thrown: they become
// a failure with backoff. Anything else (database down) throws so Inngest retries, and a run that
// still fails is recorded on the feed by onFailure (runFeedSyncFailure), fenced by the
// sync_version the event carries (read at claim or Sync now).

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
  | { gone: true }
  | {
      gone: false;
      feedLabel: string;
      decision: SyncDecision;
      skipped: SkipCounts;
      syncVersion: number;
    };

export type FeedSyncResult =
  | { status: "skipped"; reason: "feed_gone" }
  | { status: "done"; action: SyncDecision["action"] | "stale"; events: number };

export type FeedSyncFailureResult =
  { status: "skipped"; reason: "feed_gone" | "stale" } | { status: "recorded" };

export const RUN_FAILURE_MESSAGE = "The calendar could not be synced.";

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
          checkInTime: feed.checkInTime,
        });
  }
  const decision = decideSync({ feed, fetched, hash, parsed });
  return {
    gone: false,
    feedLabel: describeFeedUrl(feed.url),
    decision,
    skipped: parsed?.ok ? parsed.skipped : NO_SKIPS,
    syncVersion: feed.syncVersion,
  };
}

// Every write carries the sync_version the run read. "stale" when the write was refused because
// the feed moved since (or is gone): the apply, and each health write, which then wrote nothing.
async function applyDecision(
  feedId: string,
  decision: SyncDecision,
  syncVersion: number,
  deps: FeedSyncDeps,
): Promise<"done" | "stale"> {
  switch (decision.action) {
    case "unchanged": {
      const written = await deps.markIcalUnchanged(feedId, syncVersion);
      return written ? "done" : "stale";
    }
    case "empty_hold": {
      const consecutiveEmpty = await deps.recordIcalEmptyHold(feedId, syncVersion);
      return consecutiveEmpty === null ? "stale" : "done";
    }
    case "failure": {
      const queued = await deps.recordIcalFetchFailure(
        feedId,
        decision.message,
        decision.retryInMinutes,
        syncVersion,
      );
      return queued === null ? "stale" : "done";
    }
    case "apply": {
      const outcome = await deps.syncBlockedDates(
        feedId,
        decision.events,
        decision.etag,
        decision.contentHash,
        decision.syncVersion,
        decision.keepUids,
        decision.unreadableEvents,
      );
      return outcome === "stale" ? "stale" : "done";
    }
  }
}

export async function runFeedSync(feedId: string, deps: FeedSyncDeps): Promise<FeedSyncResult> {
  const checked = await deps.run("fetch-and-parse", () => checkFeed(feedId, deps));
  if (checked.gone) {
    return { status: "skipped", reason: "feed_gone" };
  }
  const { decision, feedLabel, skipped, syncVersion } = checked;
  const outcome = await deps.run(`record-${decision.action}`, () =>
    applyDecision(feedId, decision, syncVersion, deps),
  );
  const action = outcome === "stale" ? "stale" : decision.action;
  const events = decision.action === "apply" && outcome !== "stale" ? decision.events.length : 0;
  deps.log(
    `[ical] ${feedLabel} ${action} events=${events} recurring_ignored=${skipped.recurring} old_ignored=${skipped.old} invalid=${skipped.invalid} cancelled=${skipped.cancelled} no_uid=${skipped.noUid}`,
  );
  return { status: "done", action, events };
}

// Every retry of a run failed (database error, bad data): record it as a feed failure so the
// feed backs off, shows the error and reaches the failing-feed email. The run's error is never
// stored or logged; only the generic sentence is. expectedVersion is the sync_version from the
// event (read at claim or Sync now): a newer apply or a time zone reset since moved it, so the
// failure records nothing. null (an event sent without it) falls back to the reloaded version.
export async function runFeedSyncFailure(
  feedId: string,
  expectedVersion: number | null,
  deps: FeedSyncDeps,
): Promise<FeedSyncFailureResult> {
  // Returns only a short status: the feed (and its URL) never lands in Inngest's step state.
  const outcome = await deps.run(
    "record-run-failure",
    async (): Promise<"recorded" | "stale" | "feed_gone"> => {
      const feed = await deps.loadFeed(feedId);
      if (!feed) {
        return "feed_gone";
      }
      const queued = await deps.recordIcalFetchFailure(
        feedId,
        RUN_FAILURE_MESSAGE,
        failureBackoffMinutes(feed.consecutiveFailures + 1),
        expectedVersion ?? feed.syncVersion,
      );
      const label = describeFeedUrl(feed.url);
      if (queued === null) {
        deps.log(`[ical] ${label} run_failed_stale`);
        return "stale";
      }
      deps.log(`[ical] ${label} run_failed`);
      return "recorded";
    },
  );
  return outcome === "recorded" ? { status: "recorded" } : { status: "skipped", reason: outcome };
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
    // LANDMINE: two concurrency constraints is Inngest's maximum, so per-feed serialization is a
    // singleton. It is best effort; the sync_version fence in sync_blocked_dates is what makes a
    // late apply safe.
    singleton: { key: "event.data.ical_feed_id", mode: "skip" },
    retries: 2,
    onFailure: async ({ event, step }) => {
      const data = event.data.event.data as { ical_feed_id?: unknown; sync_version?: unknown };
      const feedId = data.ical_feed_id;
      if (typeof feedId !== "string" || feedId.length === 0) {
        return { status: "skipped", reason: "invalid" } as const;
      }
      const expectedVersion =
        typeof data.sync_version === "number" && Number.isSafeInteger(data.sync_version)
          ? data.sync_version
          : null;
      const run: FeedSyncDeps["run"] = (id, fn) => step.run(id, fn) as Promise<never>;
      return runFeedSyncFailure(feedId, expectedVersion, liveDeps(run));
    },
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
