import type { ParsedEvent } from "@/ical/parse-feed";
import { createAdminClient } from "@/lib/supabase";

// Service role (docs/design/multi-tenant.md D4): the iCal sync is a cross-tenant system job, like
// the outbox. Every write goes through a service role function scoped to one feed. Error messages
// carry the database message only, never the feed URL.

export interface ClaimedFeed {
  id: string;
  source: string;
  slot: string;
  // The fence for the run's onFailure (sent in the event data).
  syncVersion: number;
}

export interface FeedForSync {
  id: string;
  source: string;
  url: string;
  etag: string | null;
  contentHash: string | null;
  consecutiveFailures: number;
  consecutiveEmpty: number;
  timeZone: string;
  // Postgres time text ("15:00:00"), null when the unit has none.
  checkInTime: string | null;
  hasBlockedDates: boolean;
  syncVersion: number;
}

function fail(fn: string, error: { message: string }): never {
  throw new Error(`[ical] ${fn} failed: ${error.message}`);
}

export async function claimDueIcalFeeds(batchSize: number): Promise<ClaimedFeed[]> {
  const { data, error } = await createAdminClient().rpc("claim_due_ical_feeds", {
    batch_size: batchSize,
  });
  if (error) {
    fail("claim_due_ical_feeds", error);
  }
  type Row = { id: string; source: string; slot: string; sync_version: number | string };
  return ((data ?? []) as Row[]).map((row) => ({
    id: row.id,
    source: row.source,
    slot: row.slot,
    syncVersion: Number(row.sync_version),
  }));
}

// null when the feed was removed meanwhile.
export async function loadFeedForSync(feedId: string): Promise<FeedForSync | null> {
  const client = createAdminClient();
  const { data: feed, error } = await client
    .from("ical_feed")
    .select(
      "id, tenant_id, property_unit_id, source, url, etag, content_hash, consecutive_failures, consecutive_empty, sync_version",
    )
    .eq("id", feedId)
    .maybeSingle();
  if (error) {
    fail("load ical_feed", error);
  }
  if (!feed) {
    return null;
  }

  const { data: unit, error: unitError } = await client
    .from("property_unit")
    .select("property_id, check_in_time")
    .eq("tenant_id", feed.tenant_id)
    .eq("id", feed.property_unit_id)
    .maybeSingle();
  if (unitError) {
    fail("load property_unit", unitError);
  }
  if (!unit) {
    return null;
  }

  const { data: property, error: propertyError } = await client
    .from("property")
    .select("timezone")
    .eq("tenant_id", feed.tenant_id)
    .eq("id", unit.property_id)
    .maybeSingle();
  if (propertyError) {
    fail("load property", propertyError);
  }
  if (!property) {
    return null;
  }

  const { data: blocked, error: blockedError } = await client
    .from("blocked_date")
    .select("id")
    .eq("ical_feed_id", feedId)
    .limit(1);
  if (blockedError) {
    fail("load blocked_date", blockedError);
  }

  return {
    id: feed.id as string,
    source: feed.source as string,
    url: feed.url as string,
    etag: (feed.etag as string | null) ?? null,
    contentHash: (feed.content_hash as string | null) ?? null,
    consecutiveFailures: feed.consecutive_failures as number,
    consecutiveEmpty: feed.consecutive_empty as number,
    timeZone: property.timezone as string,
    checkInTime: (unit.check_in_time as string | null) ?? null,
    hasBlockedDates: (blocked ?? []).length > 0,
    syncVersion: Number(feed.sync_version),
  };
}

// "stale": the feed was applied since it was read (sync_version moved); nothing was written.
export async function syncBlockedDates(
  feedId: string,
  events: ParsedEvent[],
  etag: string | null,
  contentHash: string,
  expectedVersion: number,
  keepUids: string[],
  unreadableEvents: number,
): Promise<"applied" | "stale" | "gone"> {
  const { data, error } = await createAdminClient().rpc("sync_blocked_dates", {
    feed_id: feedId,
    events,
    etag,
    content_hash: contentHash,
    expected_version: expectedVersion,
    keep_uids: keepUids,
    unreadable_events: unreadableEvents,
  });
  if (error) {
    fail("sync_blocked_dates", error);
  }
  const row = ((data ?? []) as { status: string }[])[0];
  if (!row) {
    return "gone";
  }
  return row.status === "stale" ? "stale" : "applied";
}

// The three health writes below write nothing when sync_version moved since expectedVersion (or
// the feed is gone), and their result tells whether they wrote.

// true when written, false when nothing was written.
export async function markIcalUnchanged(feedId: string, expectedVersion: number): Promise<boolean> {
  const { data, error } = await createAdminClient().rpc("mark_ical_unchanged", {
    feed_id: feedId,
    expected_version: expectedVersion,
  });
  if (error) {
    fail("mark_ical_unchanged", error);
  }
  return data === true;
}

// The new consecutive_empty, null when nothing was written.
export async function recordIcalEmptyHold(
  feedId: string,
  expectedVersion: number,
): Promise<number | null> {
  const { data, error } = await createAdminClient().rpc("record_ical_empty_hold", {
    feed_id: feedId,
    expected_version: expectedVersion,
  });
  if (error) {
    fail("record_ical_empty_hold", error);
  }
  return typeof data === "number" ? data : null;
}

// true or false: written, the failing-feed email queued or not; null when nothing was written.

export async function recordIcalFetchFailure(
  feedId: string,
  message: string,
  retryInMinutes: number,
  expectedVersion: number,
): Promise<boolean | null> {
  const { data, error } = await createAdminClient().rpc("record_ical_fetch_failure", {
    feed_id: feedId,
    error: message,
    retry_in_minutes: retryInMinutes,
    expected_version: expectedVersion,
  });
  if (error) {
    fail("record_ical_fetch_failure", error);
  }
  return typeof data === "boolean" ? data : null;
}
