# Unit calendars: link iCal feeds, see blocked dates, Sync now

**ADW ID:** 3708e250
**Date:** 2026-12-16
**Specifications:**

- `specs/issue-94-adw-3708e250-sdlc_planner-ical-calendar-import-sync.md`
- `specs/patch/patch-adw-3708e250-add-ical-import-docs.md`
- `specs/issue-128-adw-ff710de4-sdlc_planner-single-source-busy-nights-followups.md`
- `specs/issue-155-adw-71292d50-sdlc_planner-ical-feed-degraded-health-state.md`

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
  sentence that guests are told the host will confirm dates (issue #155).
