# iCal import sync

**ADW ID:** 3708e250
**Date:** 2026-12-16
**Specifications:**

- `specs/issue-94-adw-3708e250-sdlc_planner-ical-calendar-import-sync.md`
- `specs/patch/patch-adw-3708e250-add-ical-import-docs.md`
- `specs/issue-110-adw-02e1a07e-sdlc_planner-ical-sync-follow-up-fixes.md`
- `specs/issue-117-adw-9e46f998-sdlc_planner-fix-ical-sync-follow-ups.md`
- `specs/patch/patch-adw-9e46f998-document-ical-sync-fail-closed.md`
- `specs/issue-128-adw-ff710de4-sdlc_planner-single-source-busy-nights-followups.md`
- `specs/issue-155-adw-71292d50-sdlc_planner-ical-feed-degraded-health-state.md`
- `specs/issue-166-adw-d04102f4-sdlc_planner-ical-conflict-alert-host-cancel-refund.md`
- `specs/issue-291-adw-35c0c59b-sdlc_planner-fix-inngest-concurrency-plan-limit.md`

## Overview

M3.1, the import half of D7 in `docs/design/multi-tenant.md`. Two Inngest functions in
`src/ical/` keep each linked external calendar (`ical_feed`) in step with its busy dates
(`blocked_date`). The schema and SQL functions are in `supabase/app_docs/ical-import-schema.md`;
the dashboard that links feeds and presses Sync now is in `apps/web/app_docs/unit-calendars.md`.
Both functions are registered in `src/app/api/inngest/route.ts`.

| File                | Job                                                                       |
| ------------------- | ------------------------------------------------------------------------- |
| `ical-scheduler.ts` | the `ical-scheduler` cron: claim due feeds, fan out one event per feed    |
| `ical-feed-sync.ts` | the `ical-feed-sync` function: sync one feed                              |
| `fetch-feed.ts`     | the hardened HTTP fetcher                                                 |
| `address-guard.ts`  | the SSRF guard (forbidden address ranges, guarded DNS lookup)             |
| `parse-feed.ts`     | iCalendar to `[{uid, start, end}]` in the unit's timezone (`ical.js`)     |
| `sync-decision.ts`  | what one fetch does: apply, unchanged, empty hold or failure; the backoff |
| `feed-url.ts`       | how a feed is named in logs                                               |
| `events.ts`         | the event name `ical/feed.sync` and the id rule                           |
| `ical-db.ts`        | the service role calls                                                    |

## How sync works

1. `ical-scheduler` runs every 15 minutes (`*/15 * * * *`) and stops when `ical_feeds_due` says no
   feed is due (see `inngest-executions-budget.md`). In a memoized step it calls
   `claim_due_ical_feeds(500)`, which locks due feeds with `FOR UPDATE SKIP LOCKED` and moves each
   to 15 minutes from now as a lease. A feed due within the next 5 minutes is claimed too: the lease
   starts a few seconds after the tick, so without this grace a feed would miss every second tick
   and sync only every 30 minutes, when bookings are already refused. The longest gap between
   scheduled syncs is under 25 minutes. It sends one `ical/feed.sync` event per feed, in chunks of 500, with
   the id `ical-<feed_id>-<slot>`. A retried run re-sends the same ids and Inngest drops them.
2. `ical-feed-sync` handles one event. Concurrency: 5 runs overall and 3 per `event.data.source`, so
   one slow platform cannot take every slot. 5 is the Inngest plan's maximum
   (`INNGEST_PLAN_MAX_CONCURRENCY` in `src/lib/inngest.ts`). At the design's 3,000 feeds every 15
   minutes (about 3.3 per second), 5 slots keep up only if a run holds its slot for 1.5 seconds or
   less on average. Past that, runs queue and feeds sync late, and the fix is a higher Inngest plan.
   `retries: 2`. It is also a singleton per feed
   (`singleton: { key: "event.data.ical_feed_id", mode: "skip" }`): a second event for a feed whose
   run is in progress is skipped. This is best effort (two concurrency constraints is Inngest's
   maximum, marked LANDMINE in the code); the database fence in step 4 is what makes a late apply
   safe.
3. Step `fetch-and-parse` loads the feed (with its property's timezone, its unit's `check_in_time`,
   passed to the parser, and whether it has blocked dates), fetches it, hashes the body (sha256)
   and parses it only when the hash changed. The step returns only the decision and counts, never
   the body or the URL, which would land in Inngest's step state. It also reads the feed's
   `sync_version`, carried through every decision (not only `apply`). A feed removed meanwhile ends
   as `skipped: feed_gone`.
4. Step `record-<action>` makes the one database call the decision names: `sync_blocked_dates`,
   `mark_ical_unchanged`, `record_ical_empty_hold` or `record_ical_fetch_failure`. Every one of the
   four gets that version as `expected_version`; `sync_blocked_dates` also gets `keep_uids` (the
   decision's `keepUids`) and `unreadable_events` (the decision's `unreadableEvents`). When the
   feed was applied or reset since it was read, the database writes nothing: a stale apply ends
   the run with the action `stale` (logged as `stale events=0`), and a stale
   `mark_ical_unchanged` (returns false), `record_ical_empty_hold` (returns null) or
   `record_ical_fetch_failure` (returns null; false means written without the email) changes no
   counter, `last_error` or `next_sync_at`, queues no email and is also logged as `stale`, never
   as the decision's action (issue #128). The next scheduled sync fetches again.
   An applied `sync_blocked_dates` also runs the conflict step in the same transaction (issue
   #166): new overlaps of an imported block with a confirmed booking get a `booking_conflict` and
   one `host_booking_conflict` email, conflicts whose block is gone become `block_removed`, and
   blocks that echo our own export are only counted. It returns `conflicts` and `echoes`, which
   `syncBlockedDates` (`ical-db.ts`) passes back as numbers only (the step's output); every other
   action reports 0 for both. See `supabase/app_docs/booking-conflict.md`.
5. One log line (never the URL):
   `[ical] <host> #<hash> <action> events=<n> recurring_ignored=<n> old_ignored=<n> invalid=<n> cancelled=<n> no_uid=<n> conflicts=<n> echo=<n>`.
   Since issue #210 the parser reads our own export's events (`booking-<uuid>@host-issebya`) like
   any other and the `own_ignored` count is gone: the database skips only the feed's own unit's
   UIDs (`private.is_own_unit_export_uid`, `supabase/app_docs/ical-import-schema.md`);
   `conflicts` is the number of new conflicts and `echo` the echo count of this apply.

Fetch and parse errors are never thrown: they become a `failure` decision with backoff. Anything
else (the database is down) throws, so Inngest retries. A run that still fails after its retries is
recorded by `onFailure` (`runFeedSyncFailure`): it calls `record_ical_fetch_failure` with "The
calendar could not be synced." (`RUN_FAILURE_MESSAGE`) and the backoff
`failureBackoffMinutes(consecutive_failures + 1)`, so the feed backs off, shows the error and can
reach the failing-feed email. The run's own error is never stored or logged; a feed gone meanwhile
is skipped. Inngest's `onFailure` cannot read the failed run's step output, so the run records
the `sync_version` it read under its Inngest run id (`record_ical_sync_run`, in `fetch-and-parse`
right after loading the feed and before fetching), and `onFailure` reads it back by
`event.data.run_id` (`ical_sync_run_version`, issue #154). That version is the fence: when a newer
apply or a time zone reset moved the version since the run read it, the failure records nothing,
is logged `run_failed_stale` and ends `skipped: stale`. When no row matches the run (it failed
before loading the feed, or a later run of the feed replaced the row), the fence is the
`sync_version` in the event data (`data.sync_version`, read by `claim_due_ical_feeds` or
`request_ical_sync`, issue #128); an event without a numeric `sync_version` falls back to the
version of the feed just reloaded.

Sync now from the dashboard sends the same event with an id built from the same database slot, so
a press and the scheduler never sync a feed twice for one due time (`events.ts` and
`apps/web/src/lib/ical-events.ts` are marked LANDMINE: change both together).

## Safety rules (`sync-decision.ts`)

- Never wipe on a bad fetch. A fetch or parse error records a failure; the blocked dates stay as
  they are.
- 304 Not Modified, or a body with the stored content hash, is `unchanged`. It resets the empty
  counter (`consecutive_empty = 0`), so only empty fetches in a row count toward
  `EMPTY_APPLY_AFTER`.
- A property timezone change clears `etag` and `content_hash` of its units' feeds (database
  trigger), so the next sync re-parses with the new timezone instead of returning `unchanged`. It
  also bumps `sync_version` and sets `next_sync_at = now()`, so an in-flight run ends `stale` and
  the feed re-syncs at once. A unit's `check_in_time` change does the same for that unit's feeds.
- Events that cannot be read (bad dates) but carry a UID keep their previous rows (`keepUids` /
  `keep_uids`). The feed then shows the warning "Some events in this calendar could not be read; their previous dates are kept." and its `etag` and `content_hash` are
  cleared, so the next fetch re-parses. A valid duplicate of the same UID wins over the unreadable
  one.
- Events whose UID is empty or longer than 1000 characters (`noUid`) cannot keep their rows (there
  is no UID to match), so their old rows are deleted like any UID missing from the fetch. The
  apply carries their count (`unreadableEvents`); when it is greater than 0 the feed gets a
  warning and its `etag` and `content_hash` are cleared (issue #128). The sentence is "Some events
  in this calendar could not be read." unless UIDs are also kept, which keeps the sentence above.
  An event without a UID still has its dates read: an old one counts as `old`, so it never raises
  the warning (issue #154); one whose dates cannot be read counts as `noUid`, never `invalid`. An event whose reading throws
  before its UID is read also counts as `noUid`, so the feed is marked degraded.
- An apply with kept UIDs or unreadable events also marks the feed degraded (`degraded_since`,
  issue #155). The agent then treats the unit's calendar as stale and hands over to the host
  (`calendar_degraded`), the guest page shows the unconfirmed notice, and the host page says
  guests are told the host will confirm dates. A fully readable apply clears it.
- A suspicious empty feed (no events while the feed has blocked dates) is held back
  (`empty_hold`). It is applied only on the 3rd empty fetch in a row (`EMPTY_APPLY_AFTER = 3`). An
  empty feed that never had dates is applied at once. A feed is "empty" only when it has no valid
  and no invalid events: an all-invalid feed applies with every UID kept instead of being held.
- Backoff after failures: 15 min, 30 min, 1 h, then doubling up to 6 h
  (`failureBackoffMinutes`).
- The failing-feed email (`host_ical_feed_failing`) is queued by `record_ical_fetch_failure` once
  the feed has had no success for 24 hours, and by `sync_blocked_dates` or
  `record_ical_fetch_failure` once the feed has been degraded for 24 hours (issue #155), at most
  once per feed and UTC day. The outbox worker renders it with `hostIcalFeedFailingEmail`
  (`src/outbox/emails.ts`): the source, the feed host only, failing since, the last error and a
  link to the unit. When `consecutiveFailures` is 0 and `degradedSince` is set it uses the
  degraded wording instead (see `outbox-email-notifications.md`).

## Fetch safety (`fetch-feed.ts`, `address-guard.ts`)

- https only. A URL with a user name or password is refused.
- SSRF guard: the DNS lookup is replaced by `guardedLookup`, so the check happens at connect time
  on every hop (no DNS rebinding gap). Private, loopback, link-local (cloud metadata), shared,
  multicast and reserved IPv4 and IPv6 ranges are refused, including IPv4-mapped and NAT64
  addresses. 6to4 (`2002::/16`), Teredo (`2001::/32`) and local-use NAT64 (`64:ff9b:1::/48`) are
  refused as whole ranges, because they tunnel or translate to IPv4 addresses the IPv4 list may
  refuse. An IP literal in the URL is checked before connecting.
- Redirects are followed by hand, at most 3, each new URL checked again.
- One 10 second deadline over all hops, a 2 MB body limit (`Content-Length` and the streamed
  bytes), `Accept-Encoding: identity` and any other `Content-Encoding` refused.
- Every error message is a plain sentence for the host (`FETCH_MESSAGES`) and never contains the
  URL.
- Development exception (`allowsDevLocalhost`): when the agent's `NODE_ENV` is `development`,
  `http://localhost` and `http://127.0.0.1` are fetched without the guard, for the fixture route.

## Feed URL privacy

A feed URL often carries a private token of the other platform. `describeFeedUrl` (`feed-url.ts`)
names a feed in logs by its host and the first 8 hex characters of the sha256 of the whole URL,
never the URL itself. The failing email and `last_error` never contain it either.

## Parsing rules (`parse-feed.ts`)

- Only the UID and the dates leave the parser, never a summary or description.
- An impossible date or time (for example month 13 or day 45) is counted `invalid` and skipped;
  the event's UID, when known, is reported in `invalidUids`. The check runs on the raw value
  because ical.js silently rolls it over (LANDMINE).
- All-day (`DATE`) values are taken as they are: `[DTSTART, DTEND)`, the checkout day stays free.
- Date-time values are converted to dates in the unit's (property's) timezone: UTC, an IANA
  `TZID`, or a `VTIMEZONE` defined in the file (kept local to that file). A floating time or an
  unknown `TZID` is read as the unit's local time.
- A date-time end rounds up to the next day only when its local time is later than the unit's
  `property_unit.check_in_time` (15:00 when null or unreadable). An end at or before check-in keeps
  its date, so the check-out day stays free. Example in Lisbon:
  `[2027-01-10 16:00, 2027-01-12 11:00)` blocks `2027-01-10` to `2027-01-12` (exclusive), while an
  18:00 end blocks through the 12th (exclusive end `2027-01-13`). The `DURATION` path follows the
  same rule.
- A missing `DTEND` uses `DURATION` when present, else one day. An end on or before the start
  becomes start plus one day.
- Events with `RRULE` or `RECURRENCE-ID` are skipped and counted (`recurring_ignored`).
  Platforms export each booking as its own event.
- `STATUS:CANCELLED` events are skipped. Events with no UID (or one over 1000 characters) are
  skipped. Events that ended more than 30 days ago are skipped (`old_ignored`).
- Duplicate UIDs: the last one wins.
- More than 5000 events, or a file that is not a `VCALENDAR`, is a parse error ("The calendar file
  could not be read.").

## Testing

- Unit tests in `tests/ical/` (`*.unit.test.ts`) with the `.ics` files in `tests/ical/fixtures/`
  (all-day, date-time UTC and TZID, missing DTEND, RRULE, no UID, duplicate UID, cancelled, empty,
  broken and others). They run in `yarn turbo run test --filter=./apps/guest-communication-agent`.
- The follow-up fixes are covered by `parse-feed.unit.test.ts` (impossible dates, end rounding),
  `ical-feed-sync.unit.test.ts` (the stale result, `runFeedSyncFailure`, the fence version passed
  to `syncBlockedDates`) and `address-guard.unit.test.ts` (6to4, Teredo, local-use NAT64). The
  singleton setting is configuration and is not unit-tested; the pgTAP fence test covers the
  outcome it protects (see `supabase/app_docs/ical-import-schema.md`).
- `tests/app/inngest-route.unit.test.ts` checks the concurrency limits against the Inngest plan's
  maximum.
- Issue #117 (`specs/issue-117-adw-9e46f998-sdlc_planner-fix-ical-sync-follow-ups.md`) is covered
  by `parse-feed.unit.test.ts` (11:00, exactly check-in, 18:00 and 00:00 ends, a custom
  `checkInTime`, a UTC end in Berlin, `invalidUids` and the valid duplicate case),
  `sync-decision.unit.test.ts` (`keepUids`, an all-invalid feed applies instead of `empty_hold`)
  and `ical-feed-sync.unit.test.ts` (`keepUids` and the version reach every write,
  `runFeedSyncFailure` passes the version, the log shows `invalid`, `cancelled` and `no_uid`).
- Issue #128 is covered by `ical-feed-sync.unit.test.ts` (a fenced `unchanged`, `empty_hold` or
  `failure` is logged `stale`, a failure written without the email is still `failure`,
  `unreadableEvents` reaches `syncBlockedDates`, `runFeedSyncFailure` uses the event's version,
  falls back to the reloaded one and ends `stale`), `sync-decision.unit.test.ts`
  (`unreadableEvents`), `ical-scheduler.unit.test.ts` (`sync_version` in the event data) and
  `parse-feed.unit.test.ts` (blank and overlong UIDs are `noUid`).
- Issue #154 (`specs/issue-154-adw-fcfab212-sdlc_planner-ical-review-follow-ups.md`) is covered by
  `ical-feed-sync.unit.test.ts` (the run records the version it read under its run id before
  fetching, inside `fetch-and-parse`; `onFailure` fences with the run's version when the host saved
  before the run loaded the feed, ends `stale` when the host saved after, falls back to the event's
  version when no row matches and never looks one up without a run id) and
  `parse-feed.unit.test.ts` (an old event without a UID counts as `old`).
- Issue #155 is covered by `tests/ical/ical-degraded-email.integration.test.ts` (local stack: a
  feed degraded for 24 hours queues one failing-feed email per UTC day carrying `degraded_since`;
  a freshly degraded feed queues none).
- By hand, with root `yarn dev`: on a unit page link
  `http://localhost:3011/dev/ical/airbnb-sample.ics` (served by
  `apps/web/src/app/dev/ical/[file]/route.ts` in development only), press Sync now, then edit the
  files in `apps/web/dev-fixtures/ical/` and sync again. `apps/web/dev-fixtures/ical/README.md`
  lists the scenarios (new booking, cancellation, unchanged, empty hold, broken feed).
- Issues #166 and #210 are covered by `parse-feed.unit.test.ts` (own-export UIDs are read like any
  other, fixture `tests/ical/fixtures/own-export.ics`), `ical-feed-sync.unit.test.ts` (own-export
  events passed to the database, `conflicts=` and `echo=` in the log line) and
  `tests/bookings/booking-conflict.integration.test.ts` (local stack: one conflict and one alert,
  none more on a re-apply, `block_removed` when the block is gone). By hand: with a confirmed
  booking of the unit (for example 2027-07-06 to 2027-07-09), link
  `http://localhost:3011/dev/ical/conflict-sample.ics` (`apps/web/dev-fixtures/ical/conflict-sample.ics`,
  source Booking.com, one event 2027-07-05 to 2027-07-08) and press Sync now: the log reads
  `conflicts=1`, the bookings list shows a Conflict badge. Sync again: nothing new. Move the
  event off the booking and sync: the conflict becomes `block_removed`.
