import type { SupabaseClient } from "@supabase/supabase-js";
import type { DbError } from "@/lib/db-errors";
import type { Parsed } from "@/lib/form-values";
import { ICAL_SOURCES, type IcalSource } from "@/lib/ical-sources";
import { failOnDbError } from "@/lib/supabase/db-failure";

// The Calendars section of a unit (issue #94): linked iCal feeds and the blocked dates the agent's
// sync imported. Members read, add and remove feeds under RLS; blocked dates are read only.

export const ICAL_SOURCE_TEXT = "Choose where this calendar comes from.";
export const ICAL_URL_TEXT = "Paste the calendar's https link.";
export const ICAL_FEED_LINKED_TEXT = "Calendar linked. The first sync runs within 15 minutes.";
export const ICAL_FEED_DEGRADED_TEXT =
  "Guests are told the host will confirm dates until this is fixed.";
const BLOCKED_DATES_DAYS = 90;
const URL_MAX = 2000;

export type IcalFeedValue = { source: IcalSource; url: string };

function isIcalSource(value: string): value is IcalSource {
  return (ICAL_SOURCES as readonly string[]).includes(value);
}

// https only; http://localhost or 127.0.0.1 only in development (the fixture route).
function acceptsUrl(url: URL, nodeEnv: string | undefined): boolean {
  if (url.username || url.password) {
    return false;
  }
  if (url.protocol === "https:") {
    return url.hostname.length > 0;
  }
  return (
    nodeEnv === "development" &&
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  );
}

export function parseIcalFeedForm(
  formData: FormData,
  { nodeEnv }: { nodeEnv: string | undefined },
): Parsed<IcalFeedValue> {
  const source = String(formData.get("source") ?? "");
  const url = String(formData.get("url") ?? "").trim();
  const values = { source, url };
  if (!isIcalSource(source)) {
    return { ok: false, error: ICAL_SOURCE_TEXT, values };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: ICAL_URL_TEXT, values };
  }
  if (url.length > URL_MAX || !acceptsUrl(parsed, nodeEnv)) {
    return { ok: false, error: ICAL_URL_TEXT, values };
  }
  return { ok: true, value: { source, url }, values };
}

// The page shows the host only: the path and query may carry a private token.
export function feedHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "unknown";
  }
}

export type IcalFeedRow = {
  id: string;
  source: IcalSource;
  url: string;
  last_synced_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  consecutive_failures: number;
  // Set while the feed applies with unreadable events: guests see the calendar as unconfirmed.
  degraded_since: string | null;
};

export type BlockedRange = { start_date: string; end_date: string; source: IcalSource | null };

export async function loadIcalFeeds(
  supabase: SupabaseClient,
  unitId: string,
): Promise<IcalFeedRow[]> {
  const { data, error, status } = await supabase
    .from("ical_feed")
    .select(
      "id, source, url, last_synced_at, last_success_at, last_error, consecutive_failures, degraded_since",
    )
    .eq("property_unit_id", unitId)
    .order("created_at");
  if (error) {
    return failOnDbError({ status, error }, "Could not load the calendars");
  }
  return (data ?? []) as IcalFeedRow[];
}

// YYYY-MM-DD of `now` in the property's timezone.
export function localToday(timeZone: string, now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + days * 86_400_000).toISOString().slice(0, 10);
}

// Ranges overlapping [today, today + 90 days), with the source of their feed.
export async function loadUpcomingBlockedDates(
  supabase: SupabaseClient,
  unitId: string,
  today: string,
  feeds: Pick<IcalFeedRow, "id" | "source">[],
): Promise<BlockedRange[]> {
  const { data, error, status } = await supabase
    .from("blocked_date")
    .select("ical_feed_id, start_date, end_date")
    .eq("property_unit_id", unitId)
    .gt("end_date", today)
    .lt("start_date", addDays(today, BLOCKED_DATES_DAYS))
    .order("start_date");
  if (error) {
    return failOnDbError({ status, error }, "Could not load the blocked dates");
  }
  const sources = new Map(feeds.map((feed) => [feed.id, feed.source]));
  return ((data ?? []) as { ical_feed_id: string; start_date: string; end_date: string }[]).map(
    (row) => ({
      start_date: row.start_date,
      end_date: row.end_date,
      source: sources.get(row.ical_feed_id) ?? null,
    }),
  );
}

export async function loadPropertyTimezone(
  supabase: SupabaseClient,
  propertyId: string,
): Promise<string> {
  const { data, error, status } = await supabase
    .from("property")
    .select("timezone")
    .eq("id", propertyId)
    .maybeSingle();
  if (error) {
    return failOnDbError({ status, error }, "Could not load the property");
  }
  return (data as { timezone: string } | null)?.timezone ?? "UTC";
}

type AddResult =
  { status: "created" } | { status: "not_found" } | { status: "error"; error: DbError };

// The unit is re-read under RLS; tenant_id comes from that row, never from the form.
export async function addIcalFeed(
  supabase: SupabaseClient,
  unitId: string,
  value: IcalFeedValue,
): Promise<AddResult> {
  const { data: unit, error: unitError } = await supabase
    .from("property_unit")
    .select("id, tenant_id")
    .eq("id", unitId)
    .maybeSingle();
  if (unitError) {
    return { status: "error", error: unitError };
  }
  if (!unit) {
    return { status: "not_found" };
  }
  const { error } = await supabase.from("ical_feed").insert({
    tenant_id: (unit as { tenant_id: string }).tenant_id,
    property_unit_id: unitId,
    source: value.source,
    url: value.url,
  });
  if (error) {
    return { status: "error", error };
  }
  return { status: "created" };
}

type RemoveResult =
  { status: "removed" } | { status: "not_found" } | { status: "error"; error: DbError };

export async function removeIcalFeed(
  supabase: SupabaseClient,
  unitId: string,
  feedId: string,
): Promise<RemoveResult> {
  const { data, error } = await supabase
    .from("ical_feed")
    .delete()
    .eq("id", feedId)
    .eq("property_unit_id", unitId)
    .select("id");
  if (error) {
    return { status: "error", error };
  }
  return (data ?? []).length > 0 ? { status: "removed" } : { status: "not_found" };
}

type SyncResult =
  | { status: "requested"; source: string; slot: string; syncVersion: number }
  | { status: "not_found" }
  | { status: "error"; error: DbError };

// Makes the feed due this minute; the slot names the Inngest event (see ical-events.ts).
export async function requestIcalSync(
  supabase: SupabaseClient,
  feedId: string,
): Promise<SyncResult> {
  const { data, error } = await supabase.rpc("request_ical_sync", { feed_id: feedId });
  if (error) {
    return { status: "error", error };
  }
  const row = (
    data as { source: string; slot: string; sync_version: number | string }[] | null
  )?.[0];
  return row
    ? {
        status: "requested",
        source: row.source,
        slot: row.slot,
        syncVersion: Number(row.sync_version),
      }
    : { status: "not_found" };
}
