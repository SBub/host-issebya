import type { SupabaseClient } from "@supabase/supabase-js";
import ICAL from "ical.js";
import { failOnDbError } from "@/lib/supabase/db-failure";

// The iCal export of a unit (issue #160, D7): GET /ical/<ical_export_token>.ics lists our live
// holds and confirmed bookings so Airbnb, Booking.com and VRBO block those nights. It never
// contains imported blocked dates (public.ical_export does not read them), so no loop is possible.
// The token is a bearer secret: it is never logged, only its first characters.

// LANDMINE: the column default of property_unit.ical_export_token and
// public.rotate_ical_export_token both generate encode(gen_random_bytes(24), 'hex'). A change of
// that generator must change this pattern too, or every export link becomes a 404.
const ICAL_EXPORT_TOKEN = /^[0-9a-f]{48}$/;
const ICS_SUFFIX = ".ics";

// LANDMINE: must equal the User-Agent of apps/guest-communication-agent/src/ical/fetch-feed.ts, or
// our own sync's fetches of a sibling unit's export stamp the echo rule's evidence again (issue
// #213). Exact match, so a platform whose User-Agent merely contains it still counts.
const OWN_ICAL_SYNC_USER_AGENT = "host-issebya-ical-sync";
const REDACTED_LENGTH = 6;
const RFC_LINE_OCTETS = 75;

export type ExportBooking = {
  booking_id: string;
  start_date: string;
  end_date: string;
  updated_at: string;
};

export type IcalExportLoad =
  | { status: "found"; unitName: string; bookings: ExportBooking[] }
  | { status: "not_found" }
  | { status: "error" };

type Logger = Pick<Console, "info" | "error">;

// The token of a route param "<token>.ics", or null when it is not exactly that.
export function parseExportParam(param: string): string | null {
  if (!param.endsWith(ICS_SUFFIX)) {
    return null;
  }
  const token = param.slice(0, -ICS_SUFFIX.length);
  return ICAL_EXPORT_TOKEN.test(token) ? token : null;
}

// The only form of the export path that may reach a log line.
export function redactedExportPath(param: string): string {
  return `/ical/${param.slice(0, REDACTED_LENGTH)}...`;
}

// RFC 5545 TEXT escaping. X-WR-CALNAME is an unknown property to ical.js, which writes its value
// as is, so the name is escaped here.
function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

// The .ics document: one all-day VEVENT per booking, [DTSTART, DTEND) with the exclusive end kept
// as the check-out day. Dates are plain dates, never converted through a time zone. The UID is
// stable per booking so a platform updates its block instead of adding a new one. No guest, price
// or status. ICAL.stringify writes CRLF line ends and folds by UTF-8 octets.
export function buildIcs({
  unitName,
  bookings,
}: {
  unitName: string;
  bookings: ExportBooking[];
}): string {
  const calendar = new ICAL.Component(["vcalendar", [], []]);
  calendar.addPropertyWithValue("version", "2.0");
  calendar.addPropertyWithValue("prodid", "-//host-issebya//Booking export//EN");
  calendar.addPropertyWithValue("calscale", "GREGORIAN");
  calendar.addPropertyWithValue("method", "PUBLISH");
  calendar.addPropertyWithValue("x-wr-calname", escapeText(unitName));
  for (const booking of bookings) {
    const event = new ICAL.Component("vevent");
    event.addPropertyWithValue("uid", `booking-${booking.booking_id}@host-issebya`);
    event.addPropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(booking.updated_at), true));
    event.addPropertyWithValue("dtstart", ICAL.Time.fromDateString(booking.start_date));
    event.addPropertyWithValue("dtend", ICAL.Time.fromDateString(booking.end_date));
    event.addPropertyWithValue("summary", "Reserved");
    calendar.addSubcomponent(event);
  }
  // LANDMINE: ical.js folds at foldLength octets and then prefixes the continuation with a space,
  // so a continuation line is foldLength + 1 octets. RFC 5545 allows 75, so fold at 74 here. The
  // setting is module global and the write is synchronous, so it is restored right after.
  const foldLength = ICAL.foldLength;
  ICAL.foldLength = RFC_LINE_OCTETS - 1;
  try {
    return `${calendar.toString()}\r\n`;
  } finally {
    ICAL.foldLength = foldLength;
  }
}

const NO_STORE = { "Cache-Control": "no-store" };

function empty(status: number): Response {
  return new Response(null, { status, headers: NO_STORE });
}

// The request handler behind /ical/[token]: a malformed param is a 404 without a database call,
// an unknown token a 404, a database error a 503 (the platform retries later and keeps its last
// copy). Every outcome writes one access line with the redacted path, never the token and never
// the Supabase message (which may echo the argument).
export async function handleIcalExport({
  param,
  load,
  log,
}: {
  param: string;
  load: (token: string) => Promise<IcalExportLoad>;
  log: Logger;
}): Promise<Response> {
  const path = redactedExportPath(param);
  const token = parseExportParam(param);
  if (!token) {
    log.info("ical export", path, 404);
    return empty(404);
  }
  const result = await load(token);
  if (result.status === "not_found") {
    log.info("ical export", path, 404);
    return empty(404);
  }
  if (result.status === "error") {
    log.error("ical export failed", path);
    log.info("ical export", path, 503);
    return empty(503);
  }
  log.info("ical export", path, 200);
  return new Response(buildIcs(result), {
    status: 200,
    headers: { ...NO_STORE, "Content-Type": "text/calendar; charset=utf-8" },
  });
}

// True when the request comes from our own sync agent, whose fetch is not export evidence.
export function isOwnIcalSync(userAgent: string | null): boolean {
  return userAgent?.trim() === OWN_ICAL_SYNC_USER_AGENT;
}

type ExportRow = { unit_name: string; bookings: ExportBooking[] };

// Reads the export through public.ical_export as whoever calls (anon for a calendar platform).
// recordFetch false (our own sync agent) leaves ical_export_last_fetched_at alone (issue #213).
export async function loadIcalExport(
  supabase: SupabaseClient,
  token: string,
  recordFetch: boolean,
): Promise<IcalExportLoad> {
  const { data, error } = await supabase.rpc("ical_export", { token, record_fetch: recordFetch });
  if (error) {
    return { status: "error" };
  }
  const row = (data as ExportRow[] | null)?.[0];
  if (!row) {
    return { status: "not_found" };
  }
  return { status: "found", unitName: row.unit_name, bookings: row.bookings };
}

// The unit's export token, read by a member under RLS. Kept out of UNIT_COLUMNS (host-content.ts)
// so no other page ever loads it.
export async function loadIcalExportToken(
  supabase: SupabaseClient,
  unitId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("property_unit")
    .select("ical_export_token")
    .eq("id", unitId)
    .maybeSingle();
  if (error) {
    return failOnDbError({ error }, "Could not load the export link");
  }
  return (data as { ical_export_token: string } | null)?.ical_export_token ?? null;
}

// The export link to paste into another platform: absolute when WEB_APP_URL is set.
export function icalExportUrl(baseUrl: string | null, token: string): string {
  return `${baseUrl ?? ""}/ical/${token}${ICS_SUFFIX}`;
}
