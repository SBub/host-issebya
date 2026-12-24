# Unit calendars: link iCal feeds, see blocked dates, Sync now

**ADW ID:** 3708e250
**Date:** 2026-12-16
**Specifications:**

- `specs/issue-94-adw-3708e250-sdlc_planner-ical-calendar-import-sync.md`
- `specs/patch/patch-adw-3708e250-add-ical-import-docs.md`
- `specs/issue-128-adw-ff710de4-sdlc_planner-single-source-busy-nights-followups.md`
- `specs/issue-155-adw-71292d50-sdlc_planner-ical-feed-degraded-health-state.md`
- `specs/issue-160-adw-4e21d490-sdlc_planner-booking-table-busy-nights-ical-export.md`
- `specs/patch/patch-adw-4e21d490-add-booking-ical-export-docs.md`
- `specs/issue-210-adw-a56171c3-sdlc_planner-booking-conflict-follow-ups.md`

## Overview

M3.1 (D7 import). The unit page (`src/app/dashboard/units/[unitId]/page.tsx`) has a Calendars
section where a host links the iCal export of the unit's Airbnb, Booking.com, VRBO or other
calendar, sees each feed's sync health and the dates it blocks, and can force a sync. The sync
itself runs in the agent (`apps/guest-communication-agent/app_docs/ical-import-sync.md`); the
schema is in `supabase/app_docs/ical-import-schema.md`. The web app uses only the anon key and the
user's session; RLS does the scoping.

## Calendars section

`src/app/dashboard/units/[unitId]/calendars/calendars-section.tsx`, fed by the page with
`loadIcalFeeds`, `loadUpcomingBlockedDates` and `loadPropertyTimezone` (`src/lib/ical-feeds.ts`):

- The add form (`ical-feed-form.tsx`, a client component with `useActionState`): source select and
  calendar link.
- Each feed: its source label, its host only (`feedHost`; the path and query may carry a private
  token, so the URL is never shown), last synced time in the property's timezone, last error, and
  Sync now and Remove buttons.
- When the feed's `degraded_since` is set (selected by `loadIcalFeeds` since issue #155: some
  events could not be read), the feed also shows "Guests are told the host will confirm dates until
  this is fixed." (`ICAL_FEED_DEGRADED_TEXT`).
- Blocked dates overlapping the next 90 days from today in the property's timezone, each with its
  feed's source ("Removed calendar" when the feed is no longer in the list).

`src/lib/ical-sources.ts` holds `ICAL_SOURCES` and their labels apart from `ical-feeds.ts`, which
imports server-only code, because the client form needs them too.

## Actions (`calendars/actions.ts`)

- `addIcalFeedAction`: `parseIcalFeedForm` checks the source and the URL (https only, no user name
  or password, at most 2000 characters; `http://localhost` and `http://127.0.0.1` only when
  `NODE_ENV` is `development`). `addIcalFeed` re-reads the unit under RLS and takes `tenant_id`
  from that row, never from the form; a unit the user cannot see is `not_found`. Success says "The
  first sync runs within 15 minutes."
- Duplicate link: there is no pre-check. The insert fails on the UNIQUE
  `ical_feed_property_unit_id_url_key`, and `isDuplicateIcalFeed` (`src/lib/db-errors.ts`) matches
  code `23505` plus the quoted constraint name to show "This calendar is already linked."
  `supabase/tests/ical_feed.test.sql` pins the name.
- `removeIcalFeedAction`: deletes by feed id and unit id; no row deleted is a 404. Its blocked
  dates go with it (cascade).
- `syncIcalFeedNowAction`: calls `request_ical_sync(feed_id)`, which makes the feed due this
  minute and returns its source, slot and `sync_version`, then `notifyIcalSync`
  (`src/lib/ical-events.ts`) sends `ical/feed.sync` with id `ical-<feed_id>-<slot>` and data
  `{ ical_feed_id, source, sync_version }`.

Every action validates its ids as UUIDs and revalidates the unit path.

## Sync now and the event id

The slot comes from the database (`private.ical_sync_slot`), never from a JavaScript `Date`. Two
presses in one minute return the same slot and send the same event id, and the agent's scheduler
sends that same id when it claims the feed, so Inngest syncs it once. `ical-events.ts` and the
agent's `src/ical/events.ts` are marked LANDMINE: change the name, data shape and id rule together.
`sync_version` is not part of the id: it is the fence the agent's `onFailure` records a failed run
with, so a newer successful sync since the press wins (issue #128).

A failed send is logged with the feed id only (never the URL) and swallowed:
`request_ical_sync` already made the feed due, so the scheduler sends the same event within a
minute.

## Export link

M4.1 (D7 export, issue #160). The other direction: other platforms read our bookings of the unit.

- Route: `src/app/ical/[token]/route.ts` serves `/ical/<token>.ics` (Node runtime,
  `force-dynamic`). A calendar platform has no session, so it reads through the anon client and
  `public.ical_export` checks the token (`supabase/app_docs/booking-schema.md`). `/ical` is not a
  protected prefix.
- Fetch stamp (issue #210): `public.ical_export` (now volatile) stamps
  `property_unit.ical_export_last_fetched_at` on every known token, the echo rule's evidence
  (`supabase/app_docs/booking-conflict.md`). `property_unit_set_updated_at` does not fire when only
  that stamp moves, so a platform's fetch never moves `updated_at` (the unit form's optimistic
  lock). Since issue #213 the route passes `record_fetch: false` when the trimmed User-Agent is
  exactly `host-issebya-ical-sync` (our own sync agent fetching a sibling unit's export), so only
  external platforms' fetches stamp `ical_export_last_fetched_at`. `OWN_ICAL_SYNC_USER_AGENT` in
  `src/lib/ical-export.ts` must equal the User-Agent in
  `apps/guest-communication-agent/src/ical/fetch-feed.ts`.
- Handler and writer: `src/lib/ical-export.ts`. `parseExportParam` accepts only
  `<token>.ics` with a token matching `^[0-9a-f]{48}$` (the `encode(gen_random_bytes(24), 'hex')`
  of the column default and `rotate_ical_export_token`, marked LANDMINE: change both together).
  A malformed param is a 404 without a database call, an unknown token a 404, a database error a
  503 (the platform keeps its last copy and retries). `buildIcs` writes the calendar with
  `ical.js`: one all-day `VEVENT` per booking, `[DTSTART, DTEND)` with the check-out day as the
  exclusive end, UID `booking-<booking_id>@host-issebya` (stable, so a platform updates its block),
  `SUMMARY: Reserved`, `DTSTAMP` from the booking's `updated_at`, no guest, price or status. It
  folds lines at 74 octets so a continuation line stays within RFC 5545's 75.
- Logging: every outcome writes one access line with the redacted path
  (`redactedExportPath`, `/ical/` plus the first 6 characters and `...`); never the token, never the
  Supabase error message.
- Request and access logs: `next.config.ts` drops `/ical/` from the Next.js incoming request log
  (`logging.incomingRequests.ignore`, checked by `tests/next-config.unit.test.ts`). Hosting or
  proxy access logs must not be shipped or retained with full request paths for `/ical/` (strip or
  redact the token), since the path is the secret.
- Every response carries `Cache-Control: no-store`; a calendar is `text/calendar; charset=utf-8`.
- Calendars section: under an "Export" heading, `calendars/export-link.tsx` (`ExportLink`) shows
  the link read-only with a Copy button ("Copied", or "Copy failed, select the link and copy it").
  The page reads the token with `loadIcalExportToken` (kept out of `UNIT_COLUMNS`, so no other page
  loads it) and builds the URL with `icalExportUrl`.
- Rotation: a "Make a new link" confirmation ("The current link stops working right away. Update it
  on every platform that uses it.") submits `rotateIcalExportTokenAction`, which calls
  `rotate_ical_export_token` (members only, 42501 is a 404) and revalidates the page. The new token
  is never logged.
- `WEB_APP_URL`: `webAppUrl()` in `src/lib/env.ts` (server only, read at call time, trailing
  slashes removed). When it is unset the link is relative (`/ical/<token>.ics`).

## Development fixture route

`src/app/dev/ical/[file]/route.ts` serves `dev-fixtures/ical/<file>.ics` at
`http://localhost:3011/dev/ical/<file>.ics`, only when `NODE_ENV` is `development`; anywhere else it
answers 404. The file name must match `^[a-z0-9-]+\.ics$`, so a path traversal (`..`, `/`, other
extensions) is a 404 before any file read. It answers with an `ETag` (sha256 of the file) and 304 to
a matching `If-None-Match`, so the unchanged path can be tried. `dev-fixtures/ical/README.md` lists
the fixtures and the scenarios to try.

## Tests

- `calendars/actions.unit.test.ts`: the three actions, the duplicate message, `tenant_id` from the
  unit.
- `src/lib/ical-events.unit.test.ts`: the event shape and id, the swallowed failed send.
- `src/app/dev/ical/[file]/route.unit.test.ts`: 404 outside development, the name guard, ETag and 304.
- `page.unit.test.ts`: the unit page renders the Calendars section, and a degraded feed shows the
  sentence that guests are told the host will confirm dates (issue #155). Issue #160: members see
  the export link and the rotate confirmation; the link is relative when `WEB_APP_URL` is unset.
- Issue #160, `calendars/actions.unit.test.ts` `rotateIcalExportTokenAction`: the RPC with the unit
  id and a revalidate, a 404 for an invalid id before any query and when the database refuses, a
  throw on any other error.
- `src/lib/ical-export.unit.test.ts`: the token pattern, the redacted path, the `.ics` document
  (UID, `SUMMARY: Reserved`, all-day dates, escaping, line folding, no price, guest or status),
  the export URL and `handleIcalExport` (404, 503, the calendar with `Cache-Control: no-store`).
- `src/app/ical/[token]/route.unit.test.ts`: 404 for an unknown or malformed token (no database
  call for a malformed one), a calendar for a known token with `Cache-Control: no-store`, and a 503
  on a database error that never logs the token or the error message.
- `calendars/export-link.dom.test.tsx`: the read-only link, Copy and its failure message.
