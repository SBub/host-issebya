import { createHash } from "node:crypto";
import type { FetchResult } from "@/ical/fetch-feed";
import type { ParsedEvent, ParseResult } from "@/ical/parse-feed";

// What one fetch of a feed does to its blocked dates. Never apply on a fetch or parse error;
// hold back a suspicious empty result until it comes back empty EMPTY_APPLY_AFTER times in a row.

export const EMPTY_APPLY_AFTER = 3;
const MAX_BACKOFF_MINUTES = 360;

// 15 min, 30 min, 1 h, then doubling up to 6 h.
export function failureBackoffMinutes(consecutiveFailuresAfterThis: number): number {
  const exponent = Math.max(0, consecutiveFailuresAfterThis - 1);
  return Math.min(MAX_BACKOFF_MINUTES, 15 * 2 ** Math.min(exponent, 10));
}

export function contentHash(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

export interface FeedSyncState {
  etag: string | null;
  contentHash: string | null;
  consecutiveFailures: number;
  consecutiveEmpty: number;
  hasBlockedDates: boolean;
  syncVersion: number;
}

export type SyncDecision =
  | { action: "unchanged" }
  | { action: "failure"; message: string; retryInMinutes: number }
  | { action: "empty_hold" }
  | {
      action: "apply";
      events: ParsedEvent[];
      etag: string | null;
      contentHash: string;
      // Events that could not be read: their previous rows are kept.
      keepUids: string[];
      // Events without a readable UID: their previous rows cannot be kept, the host is warned.
      unreadableEvents: number;
      // The fencing token: the apply is refused when the feed was applied since this read.
      syncVersion: number;
    };

export function decideSync({
  feed,
  fetched,
  hash,
  parsed,
}: {
  feed: FeedSyncState;
  fetched: FetchResult;
  // The body's content hash, when fetched is ok.
  hash: string | null;
  // The parse of the body, when fetched is ok and its hash changed.
  parsed: ParseResult | null;
}): SyncDecision {
  const failure = (message: string): SyncDecision => ({
    action: "failure",
    message,
    retryInMinutes: failureBackoffMinutes(feed.consecutiveFailures + 1),
  });

  if (fetched.kind === "not_modified") {
    return { action: "unchanged" };
  }
  if (fetched.kind === "error") {
    return failure(fetched.message);
  }
  const bodyHash = hash ?? contentHash(fetched.body);
  if (feed.contentHash !== null && bodyHash === feed.contentHash) {
    return { action: "unchanged" };
  }
  if (!parsed) {
    return failure("The calendar file could not be read.");
  }
  if (!parsed.ok) {
    return failure(parsed.message);
  }
  if (
    parsed.events.length === 0 &&
    parsed.invalidUids.length === 0 &&
    feed.hasBlockedDates &&
    feed.consecutiveEmpty + 1 < EMPTY_APPLY_AFTER
  ) {
    return { action: "empty_hold" };
  }
  return {
    action: "apply",
    events: parsed.events,
    etag: fetched.etag,
    contentHash: bodyHash,
    keepUids: parsed.invalidUids,
    unreadableEvents: parsed.skipped.noUid,
    syncVersion: feed.syncVersion,
  };
}
