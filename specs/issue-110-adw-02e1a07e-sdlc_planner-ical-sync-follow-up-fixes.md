# Bug: M3.1 iCal sync follow-ups (stale apply, empty counter, bad date, date-time ends, timezone change, IPv6 SSRF)

## Metadata

issue_number: `110`
adw_id: `02e1a07e`
issue_json: `{"number":110,"title":"M3.1 iCal follow-ups: stale sync can overwrite a newer one, empty-feed counter, silent failure on a bad date, date-time ends, tz in hash, IPv6 SSRF ranges"}`

## Bug Description

Six defects found in the review of PR #108 (M3.1 iCal import). Items 1 to 3 can make a booked date
look free, and M3.2 (#95, already merged) quotes availability from `blocked_date`, so a free-looking
booked date can now be quoted to a guest.

1. **Stale apply.** `ical-feed-sync` decides in step `fetch-and-parse` and writes in step
   `record-apply`. Two runs for the same feed can overlap (the scheduler's event and a later Sync
   now event have different slots, concurrency is only global and per source). Run A (older fetch)
   can write after run B (newer fetch), deleting B's new booking until the next sync.
   Expected: an apply based on an older read of the feed is refused.
2. **Empty counter survives unchanged fetches.** `mark_ical_unchanged` keeps `consecutive_empty`.
   Empty, 304, empty, 304, empty is counted as 3 empties "in a row" and wipes every blocked date.
   Expected: only 3 consecutive empty fetches apply an empty feed.
3. **Invalid date stops a feed silently.** `wallDate` turns `DTSTART;VALUE=DATE:20271345` into
   `"2027-13-45"`; the `::date` cast in `sync_blocked_dates` raises, the run fails after retries and
   no `last_error`, no `consecutive_failures`, no backoff, no failing-feed email ever happen. The feed
   is stuck forever with stale dates. Expected: the bad event is skipped and counted `invalid`, and
   any run that still fails is recorded as a feed failure.
4. **Date-time end cut to its date.** A block until `2027-01-12T18:00` local becomes
   `[2027-01-10, 2027-01-12)`, so the 12th looks free. Expected: an end later than local midnight
   rounds up to the next day, `[2027-01-10, 2027-01-13)`.
5. **Timezone change ignored.** Date-time events are converted with the property timezone, but the
   content-hash skip (and the 304 from the stored ETag) keeps the old conversion until the remote
   file changes. Expected: a timezone change forces the next sync to re-parse.
6. **IPv6 SSRF gaps.** `2002::/16` (6to4), `2001::/32` (Teredo) and `64:ff9b:1::/48` (local-use
   NAT64, RFC 8215) are not refused by `isForbiddenAddress`; each can tunnel to an IPv4 address the
   guard otherwise refuses. Expected: refused.

## Problem Statement

The iCal sync pipeline in `apps/guest-communication-agent/src/ical/` and its database functions in
`supabase/migrations/20261216194421_ical_import_sync.sql` can (1) apply an older fetch over a newer
one, (2) apply an empty feed after non-consecutive empty fetches, (3) fail a run forever without
recording it, (4) under-block date-time ends, (5) keep dates converted with an old timezone, and
(6) connect to tunnelled private addresses.

## Solution Statement

Surgical fixes, each at its root cause, the database ones in ONE new migration (never editing the
applied one):

1. **Fencing token plus per-feed singleton.**
   - New column `ical_feed.sync_version bigint not null default 0`, incremented by every successful
     apply. `loadFeedForSync` reads it; the `apply` decision carries it as `syncVersion`;
     `sync_blocked_dates` gains an `expected_version bigint` argument and, after locking the feed
     row (`FOR UPDATE`, which re-reads the latest committed row under READ COMMITTED), returns
     `status = 'stale'` and writes nothing when the stored version differs. The old 4-argument
     function is dropped (return type changes, so `create or replace` cannot be used) and the new
     one returns `(status text, upserted integer, deleted integer)` with `status in ('applied',
'stale')`; still no row when the feed is gone.
   - Per-feed serialization: add `singleton: { key: "event.data.ical_feed_id", mode: "skip" }` to
     `ical-feed-sync`, keeping the two existing concurrency limits. A concurrency key with limit 1
     is not used because Inngest allows at most two concurrency constraints per function and both
     are taken. A skipped duplicate is harmless: the run in flight fetches the feed itself, and the
     fence is the correctness guarantee if the singleton ever lets two runs overlap.
   - A refused apply is not an error: `runFeedSync` returns `{ status: "done", action: "stale",
events: 0 }` and logs `[ical] <label> stale ...`. Nothing else changes on the feed.
2. **`mark_ical_unchanged` resets `consecutive_empty` to 0** (`create or replace` in the new
   migration, same signature, comment updated).
3. **Validate dates in the parser and record failed runs.**
   - `propertyTime` rejects (returns null for) a value whose wall fields are not a real calendar
     date or time (month 1 to 12, day 1 to days-in-month, year 1 to 9999, hour 0 to 23, minute and
     second 0 to 60, 60 being a leap second). An event
     whose DTSTART or DTEND is invalid is counted in `skipped.invalid`. As defence in depth, after
     computing `start` and `end`, an event whose strings fail `isIsoDate` (already in
     `src/lib/local-date.ts`) is also counted `invalid` and skipped.
   - `onFailure` on `ical-feed-sync`: a new exported `runFeedSyncFailure(feedId, deps)` in
     `ical-feed-sync.ts`, called from `onFailure` with `event.data.event.data.ical_feed_id`. In one
     step `record-run-failure` it loads the feed (null: return `skipped: feed_gone`) and calls
     `recordIcalFetchFailure(feedId, "The calendar could not be synced.",
failureBackoffMinutes(feed.consecutiveFailures + 1))`. The step returns null, never the feed
     or the URL; the error of the failed run is never logged or stored (it may hold a database
     message, never the URL, but the message stored is always the generic sentence).
4. **Round date-time ends up.** For DTEND (and an end computed from DURATION) that is a date-time,
   compute the instant, then the unit-local date; when the unit-local time of day is not exactly
   00:00:00, add one day. DATE values are unchanged (exclusive end, checkout day free). Rule
   documented in the app doc.
5. **Clear the sync cache when the property timezone changes.** Including the timezone in the hash
   alone is not enough: a feed with an ETag gets 304 and never reaches the hash check. So the new
   migration adds an `after update of timezone on public.property` trigger (`when old.timezone is
distinct from new.timezone`), a `security definer` function `private.reset_ical_feed_cache()`
   with `search_path = ''` that sets `etag = null, content_hash = null` on every `ical_feed` of
   that property's units (same `tenant_id`). The next sync then fetches without `If-None-Match`,
   the hash differs from null, and the feed is re-parsed with the new timezone. No app change.
6. **IPv6 ranges.** Add `["2002::", 16]`, `["2001::", 32]` and `["64:ff9b:1::", 48]` to
   `IPV6_FORBIDDEN`. 6to4 is blocked as a whole range (RFC 7526 deprecated it; no real calendar host
   lives there), which is stricter than decoding the embedded IPv4 and refuses every embedded
   private address by construction. NAT64 `64:ff9b::/96` keeps its embedded-IPv4 decode.

## Steps to Reproduce

1. Item 1: in pgTAP as `service_role`, call `sync_blocked_dates` for feed A with events
   `[uid-new]`, then again with events `[]` (the older fetch). Today the second call deletes
   `uid-new`.
2. Item 2: `tests.seed_two_tenants()`, feed A has blocked dates. Call `record_ical_empty_hold`
   twice with `mark_ical_unchanged` in between: `consecutive_empty` stays 2, so `decideSync` with an
   empty parse returns `apply` (wipe) on the next empty fetch.
3. Item 3: `parseFeed` on a VEVENT with `DTSTART;VALUE=DATE:20271345` returns an event with
   `start: "2027-13-45"`; `sync_blocked_dates` with it raises `22008` and the run fails with no
   `record_ical_fetch_failure` call.
4. Item 4: `parseFeed` on `DTSTART;TZID=Europe/Lisbon:20270110T150000`,
   `DTEND;TZID=Europe/Lisbon:20270112T180000` with unit timezone `Europe/Lisbon` returns
   `end: "2027-01-12"`.
5. Item 5: set `ical_feed.etag`/`content_hash`, update the property's `timezone`: both stay set.
6. Item 6: `isForbiddenAddress("2002:7f00:1::")`, `isForbiddenAddress("2001:0:4136:e378::1")`,
   `isForbiddenAddress("64:ff9b:1::a00:1")` all return false.

## Root Cause Analysis

1. The decision is made from a read in one step and written in another, with no check that the feed
   was not written in between, and nothing serializes runs per feed. `sync_blocked_dates` locks the
   row but trusts the caller's view of it.
2. `mark_ical_unchanged` (migration lines 306 to 312) does not touch `consecutive_empty`, while
   `decideSync` (`sync-decision.ts:70-76`) reads it as "empty fetches in a row".
3. `wallDate` (`parse-feed.ts:43-45`) formats raw ICAL.Time fields with no range check (ical.js
   accepts `20271345`), and the per-event `try/catch` never sees an error. The database cast then
   throws a non-domain error, which propagates as "database down" (retry, then fail) and the
   function has no `onFailure`, so the failure never reaches the feed's health columns.
4. `toUnitDate` returns only the date of an end instant (`parse-feed.ts:221-222`), discarding the
   time of day, while the end is exclusive.
5. The skip paths (ETag 304 and the content hash) depend only on the remote bytes, but the parse
   result depends on the bytes AND the property timezone.
6. `IPV6_FORBIDDEN` and `embeddedIpv4` cover only mapped and well-known NAT64 forms; tunnelling
   prefixes were never listed.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: repo conventions (Yarn only, new migrations only, no
  em-dashes, never log the feed URL).
- `docs/conditional-docs.md`: index; entries for both iCal app docs match this task.
- `apps/guest-communication-agent/AGENTS.md`: comment rules (landmines only, no narrative).
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: agent-side behaviour doc to update
  (fence, singleton, onFailure, date validation, end rounding, IPv6 ranges).
- `supabase/app_docs/ical-import-schema.md`: schema doc to update (`sync_version`, new
  `sync_blocked_dates` signature and result, `mark_ical_unchanged`, timezone trigger, tests).
- `supabase/migrations/20261216194421_ical_import_sync.sql`: the applied migration with the current
  function bodies; read only, never edit.
- `apps/guest-communication-agent/src/ical/ical-feed-sync.ts`: decision and apply steps, Inngest
  function config; fence pass-through, `stale` result, singleton, `onFailure`.
- `apps/guest-communication-agent/src/ical/sync-decision.ts`: `FeedSyncState`, `SyncDecision`
  (`apply` gains `syncVersion`).
- `apps/guest-communication-agent/src/ical/ical-db.ts`: `loadFeedForSync` (read `sync_version`),
  `syncBlockedDates` (pass `expected_version`, return `"applied" | "stale" | "gone"`).
- `apps/guest-communication-agent/src/ical/parse-feed.ts`: date validation, end rounding.
- `apps/guest-communication-agent/src/ical/address-guard.ts`: IPv6 ranges.
- `apps/guest-communication-agent/src/ical/events.ts`: event data key is `ical_feed_id` (singleton
  key and `onFailure` read it).
- `apps/guest-communication-agent/src/lib/local-date.ts`: `isIsoDate`, `addDays`, `localDate`.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`: model for an `onFailure`
  handler (`event.data.event.data`).
- `apps/guest-communication-agent/tests/ical/ical-feed-sync.unit.test.ts`,
  `sync-decision.unit.test.ts`, `parse-feed.unit.test.ts`, `address-guard.unit.test.ts`: unit tests
  to extend.
- `supabase/tests/sync_blocked_dates.test.sql`: every call to the 4-argument function must move to
  the 5-argument one; add the fence tests.
- `supabase/tests/ical_sync_jobs.test.sql`: the "unchanged keeps consecutive_empty" assertion
  (around line 160) and the privileges list signature (around line 212).
- `supabase/tests/blocked_date.test.sql`: only mentions `sync_blocked_dates` in a comment; check it
  does not call it.

### New Files

- `supabase/migrations/<timestamp>_ical_sync_follow_ups.sql` (created with
  `yarn supabase migration new ical_sync_follow_ups`; timestamp after `20261216203321`).
- `supabase/tests/ical_timezone_change.test.sql`: pgTAP for the timezone trigger.
- `apps/guest-communication-agent/tests/ical/fixtures/invalid-date.ics` and
  `date-time-end.ics` (only if the parse tests use fixtures for these cases; inline strings are fine
  too).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. New migration

- Run `yarn supabase migration new ical_sync_follow_ups`. In the new file, with a header comment
  listing the four parts (issue #110):
  - `alter table public.ical_feed add column sync_version bigint not null default 0 check
(sync_version >= 0);` Members get no insert privilege on it (the insert grant names four columns,
    nothing to change). Comment on the column: the fencing token of `sync_blocked_dates`.
  - `drop function public.sync_blocked_dates(uuid, jsonb, text, text);` then
    `create function public.sync_blocked_dates(feed_id uuid, events jsonb, etag text,
content_hash text, expected_version bigint) returns table (status text, upserted integer,
deleted integer)` with the same body as the applied one plus: select `f.sync_version` in the
    `FOR UPDATE` read; after `if not found then return;`, if `v_feed.sync_version is distinct from
sync_blocked_dates.expected_version` then `status := 'stale'; upserted := 0; deleted := 0;
return next; return;`; in the final feed update add `sync_version = f.sync_version + 1`; return
    `status := 'applied'`. Re-create the comment, `revoke all ... from public, anon,
authenticated` and `grant execute ... to service_role` with the 5-argument signature.
  - `create or replace function public.mark_ical_unchanged(feed_id uuid)` identical to the applied
    one plus `consecutive_empty = 0`; update its comment ("resets consecutive_empty: an unchanged
    fetch breaks a run of empty fetches"). Re-state revoke and grant.
  - `create function private.reset_ical_feed_cache() returns trigger language plpgsql security
definer set search_path = ''`: `update public.ical_feed f set etag = null, content_hash = null
from public.property_unit pu where pu.tenant_id = new.tenant_id and pu.property_id = new.id and
f.tenant_id = pu.tenant_id and f.property_unit_id = pu.id; return null;`. Revoke all on it from
    public. Trigger `property_timezone_resets_ical_cache after update of timezone on public.property
for each row when (old.timezone is distinct from new.timezone) execute function
private.reset_ical_feed_cache();`. Verify the column names of `property` and `property_unit`
    (`property_unit.property_id`, `tenant_id`) in `20261210140106_tenant_core_schema.sql` first.
- No em-dashes; never put a URL in any message.

### 2. pgTAP

- `supabase/tests/sync_blocked_dates.test.sql`: add `0` (or the version read with a subquery) as
  the 5th argument to every call; select `status, upserted, deleted` where the test selected
  `upserted, deleted`; pass the current version on each successive call (read it with
  `(select sync_version from public.ical_feed where id = ...)`). Update the privilege tests'
  signatures. Add the fence tests and raise `plan(n)`:
  - an apply returns `('applied', n, m)` and moves `sync_version` from v to v + 1;
  - **regression**: two applies with the same starting version v: the first with `[uid-new]`
    applies, the second with `[]` returns `('stale', 0, 0)`, feed A still holds `uid-new`, and
    `etag`/`content_hash`/`sync_version` are those of the first apply;
  - an apply for a missing feed returns no row.
- `supabase/tests/ical_sync_jobs.test.sql`: change the unchanged assertion to expect
  `consecutive_empty = 0` with description "unchanged clears the failure state and the empty
  counter, keeps etag and hash"; update the privileges list to
  `public.sync_blocked_dates(uuid, jsonb, text, text, bigint)`.
- New `supabase/tests/ical_timezone_change.test.sql` (model on `ical_sync_jobs.test.sql`, seeded
  with `tests.seed_two_tenants()`): set `etag`/`content_hash` on feeds A and B; update property A's
  timezone to the same value: both kept; update it to another IANA zone: feed A's `etag` and
  `content_hash` are null, feed B (tenant B) unchanged, feed A's `blocked_date` rows unchanged.

### 3. Agent: fence and stale result

- `ical-db.ts`: `FeedForSync.syncVersion: number` read from `sync_version` (convert with `Number`;
  supabase-js returns bigint as number). `syncBlockedDates(feedId, events, etag, contentHash,
expectedVersion)` passes `expected_version` and returns `"applied" | "stale" | "gone"` from the
  returned row (no row: `"gone"`).
- `sync-decision.ts`: `FeedSyncState.syncVersion: number`; the `apply` decision carries
  `syncVersion: feed.syncVersion`.
- `ical-feed-sync.ts`: `applyDecision` passes `decision.syncVersion`; the `record-apply` step returns
  the outcome string; when it is `"stale"`, the result is `{ status: "done", action: "stale",
events: 0 }` and the log line uses `stale`. Widen `FeedSyncResult.action` to
  `SyncDecision["action"] | "stale"`.
- Inngest config: add `singleton: { key: "event.data.ical_feed_id", mode: "skip" }`; keep
  `concurrency` and `retries` as they are. One landmine comment: two concurrency constraints is
  Inngest's maximum, so per-feed serialization is a singleton, and the database fence is what makes
  a late apply safe.

### 4. Agent: onFailure

- `ical-feed-sync.ts`: export `RUN_FAILURE_MESSAGE = "The calendar could not be synced."` and
  `runFeedSyncFailure(feedId, deps)` that runs step `record-run-failure`: load the feed, if null
  return `{ status: "skipped", reason: "feed_gone" }`, else call
  `deps.recordIcalFetchFailure(feedId, RUN_FAILURE_MESSAGE,
failureBackoffMinutes(feed.consecutiveFailures + 1))` and return `{ status: "recorded" }`.
  Log `[ical] <describeFeedUrl label> run_failed` only (never the error or URL).
- Add `onFailure: async ({ event, step }) => ...` reading
  `(event.data.event.data as { ical_feed_id?: unknown }).ical_feed_id`, skipping when not a
  non-empty string, and calling `runFeedSyncFailure(feedId, liveDeps(run))`.

### 5. Agent: parser

- `parse-feed.ts`: add `isValidWallTime(time)` (ranges as in the Solution; day checked against
  `new Date(Date.UTC(year, month, 0)).getUTCDate()`, time fields only when `!time.isDate`);
  `propertyTime` returns null when it fails. For DTSTART null already counts `invalid`; for DTEND,
  distinguish "absent" (fallback to DURATION/one day) from "present but invalid" (count `invalid`,
  skip): check `event.hasProperty("dtend")` before treating null as absent.
- After computing `start` and `end`, skip and count `invalid` when either fails `isIsoDate`.
- End rounding: add `toUnitEnd(time, tzid, zones, timeZone)` that returns `toUnitDate(...)` for a
  DATE value and, for a date-time, the unit-local date plus one day when the unit-local time of day
  is not 00:00:00. Compute the instant the same way `toUnitDate` does (UTC, file zone, IANA zone;
  floating or unknown TZID: the wall time is already unit-local, so check its
  hour/minute/second directly), then use `zoneOffsetMs(instant, timeZone)` to get the local time of
  day: `(instant + offset) % DAY_MS !== 0`. Refactor only as much as needed to share the instant
  computation (for example a `toUnitInstant` helper returning `null` for DATE and floating values).
  Use it for DTEND and for the DURATION end. Keep the existing `end <= start` fallback.

### 6. Agent: SSRF ranges

- `address-guard.ts`: add `["2001::", 32]` (Teredo), `["2002::", 16]` (6to4) and
  `["64:ff9b:1::", 48]` (local-use NAT64) to `IPV6_FORBIDDEN` with a one-line comment each.

### 7. Unit tests (agent)

- `parse-feed.unit.test.ts`:
  - "counts an event with an impossible date as invalid": a calendar with one good event and one
    `DTSTART;VALUE=DATE:20271345`, plus one with a valid start and `DTEND;VALUE=DATE:20270230`:
    only the good event is returned, `skipped.invalid === 2`.
  - "rounds a date-time end after midnight up to the next day": `DTSTART;TZID=Europe/Lisbon:
20270110T150000`, `DTEND;TZID=Europe/Lisbon:20270112T180000`, unit `Europe/Lisbon` gives
    `{ start: "2027-01-10", end: "2027-01-13" }`; an end at exactly `20270112T000000` gives
    `end: "2027-01-12"`; a UTC end `20270112T000000Z` with unit `Europe/Lisbon` in winter (offset 0) gives `2027-01-12`, and with unit `Europe/Berlin` (01:00 local) gives `2027-01-13`.
  - Re-check the existing date-time expectations (`date-time-tzid.ics`, `date-time-utc.ics`,
    `missing-dtend.ics`): ends with a time of day now round up. Update each changed expectation
    and state the reason in the test name only if a name becomes wrong; never weaken an assertion.
- `ical-feed-sync.unit.test.ts`:
  - add `syncVersion: 3` to the `feed` fixture and expect `syncBlockedDates` to be called with
    `3` as the 5th argument;
  - "reports a stale apply without failing": `syncBlockedDates` resolves `"stale"`, result is
    `{ status: "done", action: "stale", events: 0 }`, the log line contains `stale` and not the
    URL or token;
  - "records a run failure with the generic message and the next backoff":
    `runFeedSyncFailure(FEED_ID, deps)` calls `recordIcalFetchFailure(FEED_ID, "The calendar could
not be synced.", 30)` (fixture has `consecutiveFailures: 1`), step id `record-run-failure`, no
    log line contains the URL; a removed feed returns `feed_gone` and records nothing.
- `sync-decision.unit.test.ts`: add `syncVersion` to the state fixture; the apply case expects
  `syncVersion` in the decision.
- `address-guard.unit.test.ts`: forbidden `2002:7f00:1::`, `2002:a9fe:a9fe::1` (169.254.169.254
  via 6to4), `2002:808:808::1`, `2001:0:4136:e378:8000:63bf:3fff:fdd2` (Teredo),
  `64:ff9b:1::a00:1`; still allowed `2001:4860:4860::8888` (outside `2001::/32`) and
  `64:ff9b::808:808` (well-known NAT64 of a public address).

### 8. Documentation

- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: How sync works (singleton per
  feed, `sync_version` fence and the `stale` action, `onFailure` records "The calendar could not be
  synced." with backoff); Safety rules (304/unchanged resets the empty counter; a timezone change
  clears the cache); Fetch safety (6to4, Teredo, local-use NAT64 refused); Parsing rules (impossible
  dates counted `invalid`; a date-time end later than local midnight rounds up to the next day, so
  `[10th 15:00, 12th 18:00)` blocks the 10th to the 12th; DATE ends unchanged); Testing.
- `supabase/app_docs/ical-import-schema.md`: `sync_version` column, the new
  `sync_blocked_dates(feed_id, events, etag, content_hash, expected_version)` row
  `(status, upserted, deleted)` and the stale rule, `mark_ical_unchanged` resets
  `consecutive_empty`, the timezone trigger, the new test file.
- `docs/conditional-docs.md`: add `private.reset_ical_feed_cache` / the property timezone trigger
  to the `ical-import-schema.md` conditions (append to the existing condition line, no new entry).

### 9. Browser coverage

- None: the change is confined to `apps/guest-communication-agent` (a webhook service, no browser
  surface) and `supabase/`. The dashboard already shows `last_error`; no UI changes.

### 10. Run the Validation Commands

## Test Coverage

- pgTAP `supabase/tests/sync_blocked_dates.test.sql`: two applies with the same starting version;
  the second returns `stale` and the first one's rows stay. Fails today (no fence, the second apply
  deletes `uid-new`).
- pgTAP `supabase/tests/ical_sync_jobs.test.sql`: `mark_ical_unchanged` resets `consecutive_empty`
  to 0. Fails today (it keeps 1).
- pgTAP `supabase/tests/ical_timezone_change.test.sql`: a property timezone change clears the
  feeds' `etag` and `content_hash`, only for that property. Fails today (no trigger).
- Vitest `parse-feed.unit.test.ts`: impossible dates counted `invalid` (today returned as
  `2027-13-45`); a `T18:00` end rounds up (today cut to the date).
- Vitest `ical-feed-sync.unit.test.ts`: the stale result and `runFeedSyncFailure` (do not exist
  today), and the fence version passed to `syncBlockedDates`.
- Vitest `address-guard.unit.test.ts`: 6to4, Teredo and local-use NAT64 refused (allowed today).
- The Inngest `singleton` setting itself is configuration and is not unit-tested; the database fence
  test covers the outcome it protects.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- Before the fix, write the new tests first and run
  `yarn turbo run test --filter=./apps/guest-communication-agent`: the new parser, sync and guard
  tests fail (reproduces items 1, 3, 4, 6 at the unit level).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - types of the new
  `syncVersion`, `stale` action and `onFailure`.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint.
- `yarn prettier --check .` - format (app docs, SQL is not formatted by prettier but markdown is).
- `yarn knip` - no unused export (`RUN_FAILURE_MESSAGE` must be used by the tests or kept
  internal).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unit tests pass after the fix.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the agent builds.
- `yarn turbo run build` - unfiltered, because `supabase/` changed too.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration on the local database only.
- `yarn supabase test db` - all pgTAP files, including the fence, empty counter and timezone tests.

## Notes

- No new dependency.
- The new `sync_blocked_dates` drops the 4-argument function. Agent code and migration ship in the
  same PR; a deploy window where the old agent calls the dropped signature would fail its apply and
  retry, then hit `onFailure`, never wiping data. Acceptable for a pre-production project.
- After deploy, every feed whose property timezone is later changed is re-parsed once; nothing
  re-parses on deploy itself (the hash function is unchanged).
- The end rounding blocks the checkout day of a date-time block ending after midnight (for example
  an 11:00 checkout in a date-time feed). This is the rule the issue asks for: never show a busy
  day as free. Airbnb, Booking.com and VRBO export DATE values and are unaffected.
- Only `apply` is fenced. A stale `empty_hold`, `unchanged` or `failure` can only change counters
  and `last_error`, never blocked dates; the singleton makes them rare. Wider limits (fairness keyed
  on source, per-tenant feed caps) are tracked separately per the issue.
- Never log or store the feed URL: the `onFailure` handler stores only the generic sentence and logs
  only `describeFeedUrl`'s label.
- Commits: `fix(db): ...` for the migration and pgTAP, `fix(guest-communication-agent): ...` for the
  agent; no `Co-Authored-By` line (repo rule).
