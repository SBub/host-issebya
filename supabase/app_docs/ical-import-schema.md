# iCal import schema: ical_feed, blocked_date and the sync functions

**ADW ID:** 3708e250
**Date:** 2026-12-16
**Specifications:**

- `specs/issue-94-adw-3708e250-sdlc_planner-ical-calendar-import-sync.md`
- `specs/patch/patch-adw-3708e250-add-ical-import-docs.md`
- `specs/issue-110-adw-02e1a07e-sdlc_planner-ical-sync-follow-up-fixes.md`
- `specs/issue-117-adw-9e46f998-sdlc_planner-fix-ical-sync-follow-ups.md`
- `specs/patch/patch-adw-9e46f998-document-ical-sync-fail-closed.md`
- `specs/issue-154-adw-fcfab212-sdlc_planner-ical-review-follow-ups.md`
- `specs/issue-155-adw-71292d50-sdlc_planner-ical-feed-degraded-health-state.md`
- `specs/patch/patch-adw-71292d50-document-ical-feed-degraded.md`
- `specs/issue-166-adw-d04102f4-sdlc_planner-ical-conflict-alert-host-cancel-refund.md`
- `specs/issue-210-adw-a56171c3-sdlc_planner-booking-conflict-follow-ups.md`

## Overview

Milestone M3.1, the import half of D7 in `docs/design/multi-tenant.md`. A host links the iCal
export of an external calendar (Airbnb, Booking.com, VRBO or other) to a unit; the agent's sync job
fetches it and stores its busy ranges as `blocked_date` rows. Export is not part of this migration
(M4.1).

Migrations: `supabase/migrations/20261216194421_ical_import_sync.sql` and the follow-ups in
`supabase/migrations/20261216210633_ical_sync_follow_ups.sql` and
`supabase/migrations/20261216222300_ical_sync_fail_closed.sql`, and
`supabase/migrations/20261217191802_ical_sync_run_version.sql` (issue #154), and
`supabase/migrations/20261217194309_ical_feed_degraded.sql` (issue #155). The sync job itself is
described in `apps/guest-communication-agent/app_docs/ical-import-sync.md`, the dashboard in
`apps/web/app_docs/unit-calendars.md`.

## Tables

### `ical_feed`

One external calendar of a unit: configuration plus sync health.

| Column                 | Meaning                                                                                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_id`            | immutable (`ical_feed_tenant_id_immutable` trigger)                                                                                                                                                                                       |
| `property_unit_id`     | composite foreign key (`tenant_id`, `property_unit_id`) to `property_unit`, cascades                                                                                                                                                      |
| `source`               | `airbnb`, `booking`, `vrbo` or `other`                                                                                                                                                                                                    |
| `url`                  | at most 2000 characters, https only (see below); may carry a private token                                                                                                                                                                |
| `etag`                 | the last `ETag` the feed answered with (at most 500 characters), sent as `If-None-Match`                                                                                                                                                  |
| `content_hash`         | sha256 hex of the last applied body (at most 128 characters)                                                                                                                                                                              |
| `next_sync_at`         | when the feed is due; defaults to now plus a random 0 to 15 minutes, indexed                                                                                                                                                              |
| `last_synced_at`       | the last attempt of any outcome                                                                                                                                                                                                           |
| `last_success_at`      | the last successful fetch (applied or unchanged)                                                                                                                                                                                          |
| `last_error`           | a plain sentence for the host (at most 500 characters), never the URL                                                                                                                                                                     |
| `consecutive_failures` | failed fetches or parses in a row, `>= 0`                                                                                                                                                                                                 |
| `consecutive_empty`    | suspicious empty fetches held back in a row, `>= 0`                                                                                                                                                                                       |
| `sync_version`         | the fencing token of every sync write, `bigint >= 0`, default 0, +1 on every apply and on a cache reset                                                                                                                                   |
| `sync_run_id`          | the Inngest run id of the latest per-feed sync run that loaded the feed (1 to 200 characters), nullable                                                                                                                                   |
| `sync_run_version`     | the `sync_version` that run read, `bigint >= 0`, nullable: the fence of its `onFailure` (issue #154)                                                                                                                                      |
| `degraded_since`       | timestamptz, null: since when the feed applies with unreadable events (kept UIDs or events without a readable UID); null after a fully readable apply. Written only by `sync_blocked_dates`; members read it, never write it (issue #155) |
| `updated_at`           | maintained by a `moddatetime` trigger                                                                                                                                                                                                     |

Health states (issue #155):

- ok: `degraded_since` is null and `consecutive_failures = 0`.
- degraded: `degraded_since` is set. The apply succeeded but some events could not be read, so the
  unit's busy days are not confirmed.
- failed: `consecutive_failures > 0`.

Constraints:

- `ical_feed_url_check`: `https://<host>` with no space or `@` in the authority, or
  `http://localhost` / `http://127.0.0.1` with an optional port. The http form exists only to link
  the development fixture route; the fetcher refuses it outside development and the dashboard
  accepts it only in development.
- `ical_feed_property_unit_id_url_key` UNIQUE (`property_unit_id`, `url`): the same calendar cannot
  be linked twice to one unit. The web app matches this constraint name to show its duplicate
  message, and `ical_feed.test.sql` pins it.
- UNIQUE (`tenant_id`, `id`) and UNIQUE (`tenant_id`, `property_unit_id`, `id`): targets of
  composite foreign keys. The second one is what makes a blocked date always belong to its feed's
  unit.

### `blocked_date`

The busy ranges of the last applied sync, one row per external event. No summary or description is
stored (guest names live there).

- `ical_uid` (1 to 1000 characters), `start_date`, `end_date` (exclusive: the checkout day stays
  free), `first_seen_at`, `updated_at`.
- `export_fetched_at` (issue #210): the unit's `property_unit.ical_export_last_fetched_at` when the
  row was first stored; null when our export was never fetched before; never changes afterwards.
  The echo rule's evidence, see `supabase/app_docs/booking-conflict.md`.
- `blocked_date_end_after_start`: `end_date > start_date`.
- `blocked_date_ical_feed_id_ical_uid_key` UNIQUE (`ical_feed_id`, `ical_uid`): one row per event
  of a feed, so a re-sync updates the row in place and never duplicates it.
- `blocked_date_feed_fkey` (`tenant_id`, `property_unit_id`, `ical_feed_id`) to `ical_feed`, and
  `blocked_date_unit_fkey` (`tenant_id`, `property_unit_id`) to `property_unit`, both cascading.
- No `moddatetime` trigger: `sync_blocked_dates` moves `updated_at` only when the dates change, so
  an unchanged re-sync leaves the row identical. `tenant_id` is immutable.
- Indexes: `blocked_date_unit_start_idx` (`property_unit_id`, `start_date`) and
  `blocked_date_unit_end_idx` (`property_unit_id`, `end_date`). The second serves
  `private.unit_busy_runs`, which reads `private.unit_busy_rows` with an `'infinity'` upper bound so
  only `end_date > from` narrows (issue #154).

## RLS and privileges

RLS is enabled on both tables; every policy is `to authenticated` with the member shape
(`private.member_tenant_ids()`), so owners and staff are treated the same and anon reads nothing.

| Table          | Read    | Insert                                                                 | Update | Delete  |
| -------------- | ------- | ---------------------------------------------------------------------- | ------ | ------- |
| `ical_feed`    | members | members, columns `tenant_id`, `property_unit_id`, `source`, `url` only | none   | members |
| `blocked_date` | members | none                                                                   | none   | none    |

- `ical_feed` has no update policy and no update privilege: `next_sync_at`, `etag`,
  `content_hash`, the counters and `last_error` belong to the sync job. Members cannot set them on
  insert either (column privileges). The same holds for `sync_run_id` and `sync_run_version`
  (written only by `record_ical_sync_run`); the table-level select lets members read them, which is
  harmless (a run id and a version, no secret).
- `blocked_date` is written only by `sync_blocked_dates`.
- Busy rows for availability and the public calendar are read only through
  `private.unit_busy_rows`, the single source of busy rows, which `private.unit_busy_runs` (behind
  `check_availability`) and `private.unit_busy_ranges_raw` (behind `unit_busy_ranges` and
  `public_busy_days`) both read (issue #128), see
  `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`.
- Two readers read `blocked_date` directly: the host's calendar list in the dashboard
  (`apps/web/src/lib/ical-feeds.ts`, `loadUpcomingBlockedDates`, under the member's session and
  RLS) and the agent's `loadFeedForSync` (`apps/guest-communication-agent/src/ical/ical-db.ts`,
  service role, whether the feed has rows at all). Bookings therefore do not appear in the host's
  imported calendar list, which reads `blocked_date` only. They are busy through
  `private.unit_busy_rows` and exported through `/ical/<token>.ics` (issue #160, see
  `supabase/app_docs/booking-schema.md`).
- There is no agent token policy: the sync job uses the service role.

## Functions

Every function is `security definer` with `search_path = ''`, except where the table says otherwise.

| Function                                                                                                                         | Caller                                                            | Grant                                                 |
| -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------- |
| `private.ical_sync_slot(ts)`                                                                                                     | the two functions below that return a slot                        | none (internal)                                       |
| `request_ical_sync(feed_id)`                                                                                                     | the dashboard's Sync now                                          | `authenticated`                                       |
| `claim_due_ical_feeds(batch_size default 500)`                                                                                   | the agent's `ical-scheduler` cron                                 | `service_role`                                        |
| `ical_feeds_due()`                                                                                                               | the scheduler's empty-run check; security invoker                 | `service_role`                                        |
| `sync_blocked_dates(feed_id, events, etag, content_hash, expected_version, keep_uids default '{}', unreadable_events default 0)` | `ical-feed-sync`, apply                                           | `service_role`                                        |
| `mark_ical_unchanged(feed_id, expected_version)`                                                                                 | `ical-feed-sync`, 304 or same hash                                | `service_role`                                        |
| `record_ical_empty_hold(feed_id, expected_version)`                                                                              | `ical-feed-sync`, suspicious empty fetch                          | `service_role`                                        |
| `record_ical_fetch_failure(feed_id, error, retry_in_minutes, expected_version)`                                                  | `ical-feed-sync`, fetch or parse error                            | `service_role`                                        |
| `outbox_ical_feed_failing_email(ical_feed_id)`                                                                                   | the outbox worker                                                 | `service_role`                                        |
| `record_ical_sync_run(feed_id, run_id, sync_version)`                                                                            | `ical-feed-sync`, first step                                      | `service_role`                                        |
| `ical_sync_run_version(feed_id, run_id)`                                                                                         | `ical-feed-sync`, `onFailure`                                     | `service_role`                                        |
| `private.unit_calendar_degraded(unit_id)`                                                                                        | `check_availability`, `public_calendar_degraded`; no access check | none (revoked from `public`, `anon`, `authenticated`) |
| `public_calendar_degraded(unit_id)`                                                                                              | the guest page (`/stay/[unitId]`), anyone; one boolean            | `anon`, `authenticated`                               |

Exact signatures: `sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)`,
`mark_ical_unchanged(uuid, bigint)`, `record_ical_empty_hold(uuid, bigint)`,
`record_ical_fetch_failure(uuid, text, integer, bigint)`; the older signatures are dropped.
`record_ical_sync_run(uuid, text, bigint)`, `ical_sync_run_version(uuid, text)`.

`private.unit_calendar_degraded(unit_id)` is true when any feed of the unit has `degraded_since`
set; `check_availability` now also returns it as `calendar_degraded` (issue #155), see
`apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`.

- `record_ical_sync_run`: sets `sync_run_id` and `sync_run_version` of the feed, returns false when
  the feed is gone, raises on an empty run id or a negative version. Never touches `sync_version`,
  `next_sync_at` or the health columns.
- `ical_sync_run_version`: the version recorded for that run id; null when the feed is gone or a
  later run replaced the row (`onFailure` then falls back to the event's `sync_version`).

- `request_ical_sync`: moves `next_sync_at` to the current minute at the latest, only for a feed of
  the caller's tenants, and returns `(source, slot, sync_version)`. No row when the feed is not the
  caller's. `sync_version` goes into the event data as the fence for the run's `onFailure`
  (issue #128).
- `claim_due_ical_feeds`: picks up to `batch_size` (clamped to 1 to 1000) feeds due now or within the
  next 5 minutes, ordered by `next_sync_at`, `FOR UPDATE SKIP LOCKED`, moves each to 15 minutes from
  now as a lease and returns
  `(id, source, slot, sync_version)` with the slot of the old `next_sync_at` and the feed's
  `sync_version` (the fence for the run's `onFailure`, issue #128). If the per-feed run never happens,
  the feed is claimed again after the lease with a new slot.
- `ical_feeds_due`: whether `claim_due_ical_feeds` would claim a feed now, with the same 5 minutes.
  Read only (issue #338, migration `20261226154905_scheduled_jobs_due.sql`).
- `sync_blocked_dates`: one transaction scoped to one feed. Locks the feed `FOR NO KEY UPDATE` (since
  issue #210; `FOR UPDATE` before), which still re-reads the latest committed row; when its `sync_version` differs from `expected_version` it
  returns `status = 'stale'` with `0, 0` and writes nothing, so a concurrent apply that committed
  first makes the later one stale. The weaker lock lets a confirm's conflict insert take its key
  share on the feed row (the foreign key) without waiting on a sync. Otherwise it upserts every event
  `[{uid, start, end}]` on the UNIQUE (`ical_feed_id`, `ical_uid`) (duplicate UIDs in one fetch:
  the last wins), deletes the UIDs missing from this fetch, resets the health (`etag`,
  `content_hash`, `last_success_at`, `last_error = null`, both counters 0, next sync in 15
  minutes), increments `sync_version` and returns `(status = 'applied', upserted, deleted)`.
  Events whose UID is in `keep_uids` are never upserted (even when also in `events`) nor deleted.
  When `keep_uids` is not empty, `etag` and `content_hash` are set to null and `last_error` to
  "Some events in this calendar could not be read; their previous dates are kept."; otherwise `last_error = null`. A later apply without `keep_uids` deletes the kept rows
  and clears the warning. `unreadable_events` (issue #128) counts events whose UID is empty or
  longer than 1000 characters: their old rows cannot be kept (no UID to match) and are deleted
  like any UID missing from the fetch, but when it is greater than 0 `etag` and `content_hash`
  are also set to null and, without `keep_uids`, `last_error` is "Some events in this calendar
  could not be read." The 6-argument version is dropped (a 6-argument call still works through
  the default). The 5-argument version is dropped (a 5-argument call still works through
  the default). `events` that is not an array raises `22023`; a bad
  range raises `23514` and rolls back everything. Idempotent, never touches another feed. No row
  when the feed is gone.
  Degraded state (issue #155): when `keep_uids` is not empty or `unreadable_events > 0` it sets
  `degraded_since` to `coalesce(degraded_since, now())`, so the first time is kept; a fully
  readable apply sets it to null. Both happen only under the `sync_version = expected_version`
  fence, so a stale apply leaves it untouched. Once the feed has been degraded for 24 hours it
  queues `host_ical_feed_failing` in the same transaction (same dedupe key, at most once per feed
  and UTC day). `mark_ical_unchanged`, `record_ical_empty_hold` and `record_ical_fetch_failure`
  never change `degraded_since`.
- `mark_ical_unchanged`: success without change. Clears the failure state and resets
  `consecutive_empty` to 0 (an unchanged fetch breaks a run of empty fetches); keeps the blocked
  dates, `etag` and `content_hash`. Writes only when `sync_version = expected_version`. Returns
  true when it wrote, false when the feed is gone or the version moved (issue #128).
- `record_ical_empty_hold`: keeps the blocked dates, `consecutive_empty + 1` (returned), sets
  `last_error` to "The calendar came back empty; keeping the previous dates." Not a failure. Writes
  only when `sync_version = expected_version`; otherwise nothing changes and it returns null.
- `record_ical_fetch_failure`: `consecutive_failures + 1`, `last_error` (cut to 500 characters),
  next try in `retry_in_minutes` clamped to 1 to 360 (default 15). Blocked dates are untouched.
  When the feed has had no success for 24 hours (`coalesce(last_success_at, created_at)`), it
  queues the failing-feed email in the same transaction and returns true. It also queues it when
  the feed has been degraded for 24 hours (`degraded_since <= now() - 24 hours`, issue #155), not
  only after 24 hours without success. A written failure
  without the email returns false. Writes only when `sync_version = expected_version`; otherwise
  (or when the feed is gone) nothing changes, it returns null and queues no email (issue #128).
- `outbox_ical_feed_failing_email`: the tenant owners' emails, tenant and unit names, unit id,
  source, the feed host only (never the URL), last error, failing since, the failure count and
  `degraded_since` (issue #155).

Conflict step and own-UID skip (issue #166, migration
`supabase/migrations/20261218054936_booking_conflict_host_cancel.sql`):

- `sync_blocked_dates` keeps its arguments but returns two more columns,
  `(status, upserted, deleted, conflicts, echoes)`; a stale apply returns zeros. Because the return
  type changed, the function was dropped and created (not `create or replace`).
- Own export UIDs, per unit since issue #210 (migration `20261218071851`,
  `private.is_own_unit_export_uid`): only UIDs `booking-<uuid>@host-issebya` of a booking of this
  feed's unit (the unit's own export linked back) are skipped, and a stored row of one is deleted by
  the next apply. Another unit's export (a room and its whole house) is imported like any calendar.
- After the apply (rows, health, failing-feed email) it runs `private.record_booking_conflicts`:
  open conflicts of the feed whose block is gone become `block_removed`, new overlaps with a
  confirmed booking get a `booking_conflict`, a `booking_event` `conflict` and one
  `host_booking_conflict` outbox row; blocks that echo our export are only counted. `conflicts` is
  the number of new conflicts, `echoes` the echo count. See `supabase/app_docs/booking-conflict.md`.

## Timezone and check-in changes

The `property_timezone_resets_ical_cache` trigger (`after update of timezone on public.property`,
only when the value changes) runs `private.reset_ical_feed_cache()` (`security definer`,
`search_path = ''`, no grant). It clears `etag` and `content_hash` of every feed of that property's
units, and only that property's, so the next sync re-parses the feed with the new timezone instead
of skipping it as unchanged. It also sets `sync_version = sync_version + 1` and
`next_sync_at = now()`, so an in-flight apply from before the change is `stale` and the feed
re-syncs at the next scheduler tick. Blocked dates are not touched until that sync.

The `property_unit_check_in_resets_ical_cache` trigger (`after update of check_in_time on
public.property_unit`, only when the value changes) runs `private.reset_unit_ical_feed_cache()`
(`security definer`, `search_path = ''`, no grant), which applies the same four assignments to that
unit's feeds only, because the end rounding depends on the check-in time.

## Slot and event ids

The Inngest event of one feed sync has the id `ical-<feed_id>-<slot>`. The slot is
`private.ical_sync_slot(next_sync_at)`: the UTC time to the microsecond
(`YYYYMMDD"T"HH24MISSUS`). Both Sync now and the scheduler take it from the database, never from
a JavaScript `Date`, so the same due time gives the same id and Inngest drops the second event.
Two presses in one minute return the same slot, and when the scheduler then claims the feed it
sends that same id.

## Failing-feed email

Outbox kind `host_ical_feed_failing` (added to `outbox_kind_check`), payload
`{"ical_feed_id": ...}`, dedupe key `ical-failing-<feed_id>-<UTC date YYYY-MM-DD>` with
`on conflict do nothing`: at most one email per feed per UTC day. It is queued after 24 hours
without success or after 24 hours degraded (issue #155). See
`apps/guest-communication-agent/app_docs/outbox-email-notifications.md` for how the outbox sends it.

## Tests

pgTAP files in `supabase/tests/`:

- `ical_feed.test.sql`: member isolation (owners and staff), no write of the sync columns, the
  UNIQUE and its name, https only, Sync now scoped to members and the same slot twice in a minute.
- `blocked_date.test.sql`: members read and never write, the UNIQUE, end after start, a blocked
  date always belongs to its feed's unit, cascades, and `blocked_date_unit_end_idx`.
- `sync_blocked_dates.test.sql`: idempotency, deletes, in-place updates, no other feed touched,
  health reset, full rollback on a bad range, service role only, and the fence: two applies from
  the same version, the second is `stale` and the first one's rows stay. Also kept UIDs, the
  warning and its clearing, a kept UID also in `events`, and a stale apply with `keep_uids`.
  Also `unreadable_events`: the warning, null `etag` and `content_hash`, and a clean apply with 0.
- `ical_sync_jobs.test.sql`: claim, backoff, the daily failing email, the empty hold, unchanged
  (including the reset of `consecutive_empty`), the email context and the grants (new signatures).
  Also the stale version cases of the three health functions: no write, null (fetch failure and
  empty hold), false (unchanged), no outbox row; `claim_due_ical_feeds` returns `sync_version`.
- `ical_sync_run.test.sql`: the run columns and functions exist, are security definer and service
  role only, write and read by run id, never move `sync_version` or the health columns, a later run
  replaces the row; members cannot set the columns on insert or update them.
- `ical_timezone_change.test.sql`: a property timezone change clears the feeds' `etag` and
  `content_hash`, only for that property, bumps `sync_version` and sets `next_sync_at`; an
  in-flight apply is `stale`; the `check_in_time` trigger; its function is not executable by
  `authenticated` or `anon`.
- `ical_feed_degraded.test.sql` (issue #155): `degraded_since` is set and its first time kept,
  cleared on a readable apply, untouched by a stale apply and by the other health writes, the
  24-hour email from an apply and from a failure, `check_availability.calendar_degraded` and
  `public_calendar_degraded`.
- `check_availability.test.sql`: updated for the `calendar_degraded` key (issue #155).

Run them against the local stack only:

```sh
yarn supabase start
yarn supabase db reset
yarn supabase test db
```
