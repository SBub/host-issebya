# Bug: iCal sync follow-ups to #110 (check-out day over-blocked, malformed bookings freed, tz change vs in-flight run, log counts, unfenced health writes)

## Metadata

issue_number: `117`
adw_id: `9e46f998`
issue_json: `{"number":117,"title":"iCal follow-ups to #110: date-time ends block the check-out day, malformed bookings freed silently, tz change vs in-flight run, log counts, unfenced health writes"}`

## Bug Description

Five defects found in the code review of PR #115 (issue #110) in the iCal import sync
(`apps/guest-communication-agent/src/ical/`, `supabase/migrations/`):

1. **Over-blocking of the check-out day.** `toUnitEnd` in `parse-feed.ts` rounds every DATE-TIME
   end later than local midnight up to the next day. `blocked_date` is a set of nights with an
   exclusive end (`daterange '[)'`, `20261216203321_availability_quote.sql` lines 76-80). A booking
   `DTSTART;TZID=Europe/Lisbon:20270110T160000` / `DTEND;TZID=Europe/Lisbon:20270112T110000` is
   stored as `[2027-01-10, 2027-01-13)`: a guest arriving on the 12th is told the unit is busy.
   Expected: `[2027-01-10, 2027-01-12)`. Every feed that uses date-time values loses its turnover
   days.
2. **A malformed booking is silently freed.** An event with a bad `DTSTART` or `DTEND` is counted
   `invalid` and left out of `events`, so `sync_blocked_dates` deletes its existing row (UID missing
   from the fetch), the run succeeds and `last_error` is cleared. Expected: the existing row is kept
   and the host sees a warning.
3. **A time zone change can be undone by a run in flight.** `private.reset_ical_feed_cache()`
   (trigger `property_timezone_resets_ical_cache`) clears `etag` and `content_hash` but does not
   raise `sync_version`. A run that read version N before the change applies its old-zone dates
   with the fence still at N, writes back the hash and etag, and every later sync is `unchanged`:
   the new zone is never applied. A feed in backoff also waits out its backoff.
4. **The sync log hides skipped events.** The `[ical]` log line prints `recurring_ignored` and
   `old_ignored` only, not `invalid`, `cancelled` or `noUid`.
5. **Unfenced health writes.** `mark_ical_unchanged`, `record_ical_empty_hold` and
   `record_ical_fetch_failure` take no `expected_version`. A stale run whose download failed can
   record a false "Last error" and back off a feed that a newer run just synced.

## Problem Statement

The parser's end rule ignores the unit's check-in time, the apply path fails open per row, the
timezone reset does not move the fencing token, the log drops three skip counters, and three of the
four writes of a sync run are not fenced by `sync_version`.

## Solution Statement

1. `toUnitEnd` rounds a DATE-TIME end up only when its local time of day is later than the unit's
   `property_unit.check_in_time` (15:00 when null). `loadFeedForSync` reads `check_in_time`;
   `parseFeed` takes it as an option. Because the parse now also depends on `check_in_time`, a
   change of a unit's `check_in_time` resets that unit's feed cache the same way a timezone change
   does (see Notes).
2. `parseFeed` returns the UIDs of invalid events (`invalidUids`). The `apply` decision carries
   them as `keepUids`; a new migration replaces `sync_blocked_dates` with a version taking
   `keep_uids text[] default '{}'`: rows of those UIDs are neither deleted nor updated, the fence is
   kept, and when `keep_uids` is non-empty `last_error` becomes
   "Some events in this calendar could not be read; their previous dates are kept." (not a failure:
   `consecutive_failures` stays 0) and `etag`/`content_hash` are stored as null, so the next sync
   re-parses and re-applies instead of being marked `unchanged` (which would clear the warning
   while the feed is still broken).
3. The same migration replaces `private.reset_ical_feed_cache()` so it also sets
   `sync_version = sync_version + 1` and `next_sync_at = now()`.
4. The log line adds `invalid=<n> cancelled=<n> no_uid=<n>`.
5. The same migration drops and recreates `mark_ical_unchanged`, `record_ical_empty_hold` and
   `record_ical_fetch_failure` with a required `expected_version bigint`; each is a no-op when
   `sync_version` differs. `runFeedSync` passes the version it read; `runFeedSyncFailure` passes
   the version it just loaded.

## Steps to Reproduce

1. Item 1: `parseFeed` of a VEVENT `DTSTART;TZID=Europe/Lisbon:20270110T160000`,
   `DTEND;TZID=Europe/Lisbon:20270112T110000` with `timeZone: "Europe/Lisbon"` returns
   `end: "2027-01-13"` (expected `2027-01-12`). Existing test "rounds a date-time end after midnight
   up to the next day" in `tests/ical/parse-feed.unit.test.ts` encodes the wrong rule.
2. Item 2: `yarn supabase db reset`; as service role call `sync_blocked_dates` for feed A with
   `uid-1`; then call it again with `[]` (what the agent sends when `uid-1` became unparseable):
   the `uid-1` row is deleted and `last_error` is null.
3. Item 3: as service role read feed A's `sync_version` (N); `update public.property set timezone =
'Europe/Berlin'` for property A; `sync_blocked_dates(..., expected_version => N)` returns
   `applied` (expected `stale`).
4. Item 4: run `runFeedSync` on a feed with a cancelled event: the log line has no `cancelled=`.
5. Item 5: apply once (version N to N+1), then call `record_ical_fetch_failure` as a run that read
   N: it records the error and backs off.

## Root Cause Analysis

- Item 1: #110 asked for "a date-time end later than local midnight rounds up". Midnight is the
  wrong threshold: a stay's nights are `[check-in day, check-out day)`, and a check-out in the
  morning leaves that day free for the next arrival. Only an end later than the time the next guest
  could check in makes that day unusable. `toUnitEnd` has no input for the check-in time.
- Item 2: `parseFeed` drops invalid events without telling the caller which UIDs they were, and
  `sync_blocked_dates` deletes every UID of the feed absent from `events` and sets
  `last_error = null`.
- Item 3: the fence token `sync_version` is moved only by `sync_blocked_dates`; the trigger that
  invalidates the parse input does not move it, so an apply based on the pre-change read passes the
  fence.
- Item 4: `runFeedSync`'s log template lists two of five `SkipCounts`.
- Item 5: the health functions predate `sync_version` (migration `20261216194421`) and #110 only
  fenced the apply.

## Relevant Files

Use these files to fix the bug:

- `AGENTS.md`, `apps/guest-communication-agent/AGENTS.md` - conventions (comment style: only
  landmines, no narrative comments).
- `docs/design/multi-tenant.md` - D4/D7 (service role sync job functions); no design change.
- `docs/conditional-docs.md` - index; update the `supabase/app_docs/ical-import-schema.md` and
  `apps/guest-communication-agent/app_docs/ical-import-sync.md` conditions with the new trigger.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md` - parsing rules (end rounding),
  run steps, log line, testing; must be updated.
- `supabase/app_docs/ical-import-schema.md` - function table and descriptions, timezone change
  section, tests section; must be updated.
- `apps/guest-communication-agent/src/ical/parse-feed.ts` - `toUnitEnd`, `parseFeed` options and
  result (`invalidUids`).
- `apps/guest-communication-agent/src/ical/sync-decision.ts` - `apply` decision gains `keepUids`;
  the empty-hold rule must not treat an all-invalid feed as empty.
- `apps/guest-communication-agent/src/ical/ical-feed-sync.ts` - passes `checkInTime`, `keepUids`
  and the version to every write; log line.
- `apps/guest-communication-agent/src/ical/ical-db.ts` - `loadFeedForSync` (`check_in_time`),
  RPC wrappers with the new parameters.
- `supabase/migrations/20261216194421_ical_import_sync.sql`,
  `supabase/migrations/20261216210633_ical_sync_follow_ups.sql` - the current function bodies to
  copy into the new migration (read only; never edited).
- `supabase/migrations/20261210140106_tenant_core_schema.sql` - `property_unit.check_in_time time
null`.
- `apps/guest-communication-agent/tests/ical/parse-feed.unit.test.ts`,
  `tests/ical/sync-decision.unit.test.ts`, `tests/ical/ical-feed-sync.unit.test.ts`,
  `tests/ical/fixtures/date-time-tzid.ics`, `tests/ical/fixtures/date-time-utc.ics` - unit tests
  and fixtures whose expectations follow the corrected rule.
- `supabase/tests/sync_blocked_dates.test.sql`, `supabase/tests/ical_sync_jobs.test.sql`,
  `supabase/tests/ical_timezone_change.test.sql` - pgTAP to extend; `ical_sync_jobs.test.sql`
  calls the health functions with their old signatures and lists them in its grants check.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/calendars-section.tsx` - shows
  `last_error` as "Last error: ..."; the warning appears there unchanged (no code change).

### New Files

- `supabase/migrations/<timestamp>_ical_sync_fail_closed.sql` - created with
  `yarn supabase migration new ical_sync_fail_closed` (timestamp later than `20261216210633`).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. New migration `ical_sync_fail_closed`

- Run `yarn supabase migration new ical_sync_fail_closed`. Header comment lists the five changes
  (issue #117). No em-dashes.
- `sync_blocked_dates`: `drop function public.sync_blocked_dates(uuid, jsonb, text, text, bigint);`
  then `create function public.sync_blocked_dates(feed_id uuid, events jsonb, etag text,
content_hash text, expected_version bigint, keep_uids text[] default '{}')` with the same return
  type and body as `20261216210633`, changed as follows:
  - `v_keep text[] := coalesce(sync_blocked_dates.keep_uids, '{}')`.
  - The upsert skips events whose UID is in `v_keep` (`where not (e.value ->> 'uid' = any (v_keep))`),
    so a kept row is never rewritten.
  - The delete keeps them: `and b.ical_uid <> all (v_uids) and b.ical_uid <> all (v_keep)`.
  - The feed update: `etag = case when cardinality(v_keep) > 0 then null else sync_blocked_dates.etag end`,
    same for `content_hash`; `last_error = case when cardinality(v_keep) > 0 then 'Some events in
this calendar could not be read; their previous dates are kept.' else null end`;
    `consecutive_failures = 0`, `last_success_at = now()` and `sync_version + 1` as before.
  - Comment on the function, `revoke all ... from public, anon, authenticated`,
    `grant execute ... to service_role` on the 6-argument signature.
- `mark_ical_unchanged`: drop `(uuid)`, create `(feed_id uuid, expected_version bigint)` with the
  `20261216210633` body plus `and f.sync_version = mark_ical_unchanged.expected_version`. Comment,
  revoke, grant.
- `record_ical_empty_hold`: drop `(uuid)`, create `(feed_id uuid, expected_version bigint) returns
integer` with the `20261216194421` body plus the same version condition (null when stale or
  gone). Comment, revoke, grant.
- `record_ical_fetch_failure`: drop `(uuid, text, integer)`, create `(feed_id uuid, error text,
retry_in_minutes integer, expected_version bigint) returns boolean` with the `20261216194421`
  body plus `and f.sync_version = record_ical_fetch_failure.expected_version` in the update
  (`if not found then return false` already covers stale: no counter, no `last_error`, no outbox
  row). Comment, revoke, grant.
- `create or replace function private.reset_ical_feed_cache()`: same as `20261216210633` plus
  `sync_version = f.sync_version + 1, next_sync_at = now()`. Update its comment. The trigger
  `property_timezone_resets_ical_cache` is unchanged.
- New `private.reset_unit_ical_feed_cache()` trigger function (`security definer`,
  `search_path = ''`, `revoke all ... from public`) applying the same four assignments to the feeds
  of `new.tenant_id`/`new.id`, and trigger `property_unit_check_in_resets_ical_cache`
  `after update of check_in_time on public.property_unit for each row when
(old.check_in_time is distinct from new.check_in_time)`.
- Never edit `20261216194421_ical_import_sync.sql` or `20261216210633_ical_sync_follow_ups.sql`.

### 2. pgTAP

- `supabase/tests/sync_blocked_dates.test.sql` (bump `plan`):
  - Apply `uid-1`, `uid-2`; then apply `[uid-2 with new dates]` with `keep_uids => '{uid-1}'`:
    `uid-1` keeps its row (same dates, `updated_at` unchanged), `uid-2` is updated, returns
    `applied`.
  - Feed health after that apply: `last_error` is the exact warning sentence,
    `consecutive_failures = 0`, `etag` and `content_hash` null, `sync_version` incremented.
  - A UID in `keep_uids` that also appears in `events` is not rewritten.
  - A later apply without `keep_uids` (5-argument call, default) deletes `uid-1` and clears
    `last_error` (the warning goes away once the feed is readable).
  - A stale `expected_version` with `keep_uids` still writes nothing.
  - Update the grants calls if they name the signature.
- `supabase/tests/ical_sync_jobs.test.sql` (bump `plan`):
  - Every existing call gains the feed's current `sync_version` (read it into a psql variable or
    use `(select sync_version from public.ical_feed where id = ...)`).
  - New cases: `mark_ical_unchanged`, `record_ical_empty_hold` and `record_ical_fetch_failure`
    with a wrong `expected_version` change nothing (`last_error`, counters, `next_sync_at`,
    `last_success_at`), `record_ical_empty_hold` returns null, `record_ical_fetch_failure` returns
    false and queues no outbox row even 25 hours after the last success.
  - The grants list uses the new signatures (`mark_ical_unchanged(uuid, bigint)`,
    `record_ical_empty_hold(uuid, bigint)`, `record_ical_fetch_failure(uuid, text, integer, bigint)`,
    `sync_blocked_dates(uuid, jsonb, text, text, bigint, text[])`).
- `supabase/tests/ical_timezone_change.test.sql` (bump `plan`):
  - Same timezone: `sync_version` and `next_sync_at` unchanged.
  - Another timezone: `sync_version` is the old value + 1 and `next_sync_at = now()` for feed A
    (set `next_sync_at` to `now() + interval '6 hours'` first to model a feed in backoff); feed B
    untouched.
  - The in-flight run: `sync_blocked_dates(feed A, ..., expected_version => <version before the
change>)` returns `stale` and writes no `etag`/`content_hash`.
  - `check_in_time` change on unit A: feed A's `etag`/`content_hash` null, `sync_version + 1`;
    same value again changes nothing; feed B untouched; the new trigger function is not executable
    by `authenticated` or `anon`.

### 3. Parser: check-in time threshold and invalid UIDs (`parse-feed.ts`)

- `parseFeed(text, { timeZone, today, checkInTime })` with `checkInTime: string | null`
  (Postgres `time` text such as `"15:00:00"`). Parse `HH:MM[:SS]` to seconds of day; null or
  unparseable falls back to `DEFAULT_CHECK_IN = 15 * 3600`.
- `toUnitEnd(time, tzid, zones, timeZone, checkInSeconds)`: for a DATE-TIME end compute the local
  seconds of day (`hour*3600 + minute*60 + second` for a floating time;
  `(((instant + zoneOffsetMs(instant, timeZone)) % DAY_MS) + DAY_MS) % DAY_MS / 1000` for an
  instant) and add one day only when it is `> checkInSeconds`. 00:00, 11:00 and exactly the
  check-in time keep the date; 18:00 rounds up. Rewrite its comment to state the rule (nights with
  an exclusive end; the check-out day is free unless the end is later than check-in).
  The DURATION path uses the same function.
- `ParseResult` ok branch gains `invalidUids: string[]`. Read the UID before `try` can fail on the
  dates: declare `let uid: string | null = null` per event; every `skipped.invalid += 1` (bad
  DTSTART, bad DTEND, non-ISO start or end, and the `catch`) adds `uid` to a `Set` when it is
  known. Return the set as an array, minus any UID that ended up in `byUid` (a valid duplicate wins).

### 4. Decision (`sync-decision.ts`)

- The `apply` decision gains `keepUids: string[]` (from `parsed.invalidUids`).
- The empty-hold rule treats a parse as empty only when `events.length === 0 &&
invalidUids.length === 0`; an all-invalid feed applies with `keepUids` (its rows are kept and the
  warning shown) instead of being held as "came back empty".

### 5. Database wrappers (`ical-db.ts`)

- `FeedForSync` gains `checkInTime: string | null`; `loadFeedForSync` selects
  `property_id, check_in_time` from `property_unit`.
- `syncBlockedDates(feedId, events, etag, contentHash, expectedVersion, keepUids)` sends
  `keep_uids`.
- `markIcalUnchanged(feedId, expectedVersion)`, `recordIcalEmptyHold(feedId, expectedVersion)`,
  `recordIcalFetchFailure(feedId, message, retryInMinutes, expectedVersion)` send
  `expected_version`.

### 6. Sync run (`ical-feed-sync.ts`)

- `checkFeed` passes `checkInTime: feed.checkInTime` to `parseFeed` and returns `syncVersion:
feed.syncVersion` in `Checked`.
- `applyDecision(feedId, decision, syncVersion, deps)` passes the version to all four calls and
  `decision.keepUids` to `syncBlockedDates`.
- `runFeedSyncFailure` passes `feed.syncVersion` of the feed it just loaded.
- Log line: `[ical] <label> <action> events=<n> recurring_ignored=<n> old_ignored=<n>
invalid=<n> cancelled=<n> no_uid=<n>`. Never the URL.

### 7. Unit tests

- `tests/ical/parse-feed.unit.test.ts`:
  - Replace "rounds a date-time end after midnight up to the next day" with "rounds a date-time end
    up only when it is later than the check-in time": Lisbon `DTSTART 20270110T160000`, ends
    `20270112T110000` -> end `2027-01-12`; `20270112T150000` (exactly check-in, null check-in
    time) -> `2027-01-12`; `20270112T180000` -> `2027-01-13`; `20270112T000000` -> `2027-01-12`;
    `checkInTime: "10:00:00"` with an 11:00 end -> `2027-01-13`; UTC `20270112T150000Z` in
    `Europe/Berlin` (16:00 local) -> `2027-01-13`.
  - Update the fixture expectations: `date-time-tzid.ics` `tzid-custom` ends 00:30 ->
    `2027-07-12`, `tzid-iana` (16:00 Lisbon) stays `2027-03-04`, `floating` (10:00) ->
    `2027-04-02`; `date-time-utc.ics` (10:00Z / 11:00 Lisbon) -> `2027-08-03` in both zones. Fix
    the comments above them.
  - "counts an event with an impossible date as invalid" also asserts
    `invalidUids: ["bad-start", "bad-end"]`; add a case where an invalid duplicate of a valid UID
    is not in `invalidUids`.
  - Every other `toEqual` on a full result gains `invalidUids: []`; options gain `checkInTime: null`.
- `tests/ical/sync-decision.unit.test.ts`: `apply` carries `keepUids`; an all-invalid parse with
  blocked dates applies (not `empty_hold`).
- `tests/ical/ical-feed-sync.unit.test.ts`:
  - `feed` gains `checkInTime: null`; `syncBlockedDates` is called with `keepUids` as its 6th
    argument (`[]` for `CALENDAR`, the bad UID for a calendar with one bad event).
  - `markIcalUnchanged`, `recordIcalEmptyHold`, `recordIcalFetchFailure` are called with
    `feed.syncVersion` (3); `runFeedSyncFailure` passes it too.
  - The log line contains `invalid=1 cancelled=1 no_uid=1` for a calendar with one event of each,
    and still never the URL or token.

### 8. Documentation

- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: replace the midnight rounding rule
  with the check-in rule and the Lisbon 16:00 to 11:00 example; invalid events keep their previous
  rows and set the warning; every write carries `expected_version`; the new log line; Testing lists
  the new cases and links this plan.
- `supabase/app_docs/ical-import-schema.md`: new signatures in the function table, `keep_uids` and
  the warning in `sync_blocked_dates`, the fence on the three health functions, the timezone
  section (version bump, `next_sync_at = now()`) plus the `check_in_time` trigger, Tests section.
- `docs/conditional-docs.md`: add `property_unit_check_in_resets_ical_cache` and
  `private.reset_unit_ical_feed_cache` to the schema doc's trigger condition.

### 9. Browser coverage

- None: the change is in a webhook/worker service and the database. `apps/web` only displays
  `last_error` text, which already renders any string; the profile's Review section reviews it from
  the diff. No E2E spec, no screenshots.

### 10. Run the Validation Commands

## Test Coverage

- `apps/guest-communication-agent/tests/ical/parse-feed.unit.test.ts` (unit): 11:00, exactly
  check-in, 18:00 and 00:00 ends; catches the check-out day being blocked (the 11:00 case fails
  today with `2027-01-13`). The `invalidUids` assertion catches invalid events being dropped
  without their UIDs.
- `apps/guest-communication-agent/tests/ical/ical-feed-sync.unit.test.ts` (unit): `keepUids` and
  the version reach every write; the log shows `invalid`, `cancelled`, `no_uid`. Fails today
  (arguments and log fields missing).
- `supabase/tests/sync_blocked_dates.test.sql` (pgTAP): a kept UID survives an apply and the
  warning is set; fails today (the function has no `keep_uids`, the row is deleted).
- `supabase/tests/ical_timezone_change.test.sql` (pgTAP): a timezone change makes an in-flight
  apply `stale` and moves `next_sync_at` to now; fails today (`applied`).
- `supabase/tests/ical_sync_jobs.test.sql` (pgTAP): health functions with a moved version write
  nothing; fails today (no such parameter, the write happens).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - new signatures line up.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules.
- `yarn prettier --check .` - formatting of code, SQL-adjacent docs and this plan.
- `yarn knip` - no dead exports left behind.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - parser, decision and sync unit
  tests (run once before the fix to see the new parser test fail on `2027-01-13`).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the app builds.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration on top of the existing ones (local only).
- `yarn supabase test db` - every pgTAP file, including the extended `sync_blocked_dates`,
  `ical_sync_jobs` and `ical_timezone_change` tests.
- `grep -rn $'\u2014' supabase/migrations apps/guest-communication-agent/src/ical apps/guest-communication-agent/app_docs supabase/app_docs specs/issue-117-*` -
  must print nothing (no em-dashes).

## Notes

- Fallback check-in time 15:00 is the issue's rule; it lives in one constant in `parse-feed.ts`.
- The `check_in_time` trigger is a direct consequence of item 1: the parse now depends on
  `check_in_time`, and without resetting the cache a host who changes it would keep the old
  rounding until the remote file changes, exactly the problem #110 fixed for the timezone.
- Storing `etag`/`content_hash` as null while `keep_uids` is non-empty makes a feed with unreadable
  events re-download and re-apply every 15 minutes, so the warning stays visible until the platform
  fixes the event; `mark_ical_unchanged` would otherwise clear it on the next 304. The cost is one
  full download per 15 minutes for such feeds only.
- An event that fails before its UID is read (an exception from ical.js on the UID itself) has no
  row to keep and is counted `invalid` only; events counted `noUid` are not kept either (they can
  never have had a row).
- Health-function return values are unchanged in shape; a fenced no-op is not reported to the run
  (the run's action is still logged as the decision). Only `sync_blocked_dates` reports `stale`.
- The feed URL never enters logs, step output, events or `last_error`; the warning is a fixed
  sentence.
- No new dependency. No change to `apps/web`.
- Commits: `fix(db): ...` for the migration and pgTAP, `fix(guest-communication-agent): ...` for
  the app, no scope for `specs/` and `docs/`.
