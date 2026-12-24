# Chore: M3 follow-ups: one source of truth for busy nights, busy-runs filter, honest sync log, fenced onFailure, unreadable UID warning, eval needle

## Metadata

issue_number: `128`
adw_id: `ff710de4`
issue_json: `{"number":128,"title":"M3 follow-ups: one source of truth for busy nights (before M4), busy-runs filter, honest sync log, fenced onFailure, unreadable UID warning, eval needle"}`

## Chore Description

Six follow-ups from the reviews of PR #118 (issue #117) and PR #119 (issue #114). Item 1 must land
before M4 adds bookings.

1. **One source of truth for "is this night busy?"** `public.check_availability` (and so the agent's
   `get_quote` gate) reads `private.unit_busy_runs`, while `public.unit_busy_ranges` and
   `public.public_busy_days` read `private.unit_busy_ranges_raw`. Each of the two selects
   `public.blocked_date` on its own, and the docs tell M4 to add bookings only to the raw one. Fix:
   one private function, `private.unit_busy_rows(p_unit_id uuid, p_from date, p_to date)`, returns
   the busy rows `(start_date, end_date)` of a unit that overlap `[p_from, p_to)` (today only
   `blocked_date`; M4 adds `booking` rows with status hold or confirmed there, as a `union all`).
   Both `unit_busy_runs` and `unit_busy_ranges_raw` read only from it. Both app docs name it as the
   single extension point. pgTAP proves a row added through the single source shows up in
   `check_availability`, `public_busy_days` and `unit_busy_ranges`.
2. **`unit_busy_runs` reads every row of the unit.** It now reads through `unit_busy_rows` with
   `p_to = 'infinity'::date`, so only the lower side (`end_date > p_from`) filters: runs that chain
   past the stay's end still see the later rows. `unit_busy_ranges_raw` passes its real `p_to`.
3. **Honest sync log.** `applyDecision` in `ical-feed-sync.ts` ignores the results of the fenced
   health writes and the log prints `decision.action`. A trap found during research:
   `record_ical_fetch_failure` returns `false` both when it wrote nothing (stale or gone) **and**
   when it wrote the failure but queued no email (the common case), so "false means stale" would
   log almost every real failure as `stale`. Fix in SQL first: it returns `null` when nothing was
   written (still `true`/`false` for email queued or not). `record_ical_empty_hold` already returns
   `null` when nothing was written. `mark_ical_unchanged` returns `void`, so it gets the same
   treatment: it returns `boolean` (`true` written, `false` nothing written), so an `unchanged`
   that was fenced is also logged `stale`. Then `applyDecision` returns `"stale"` for each of those.
4. **Fence `onFailure` with the version the run read.** Inngest's `onFailure` cannot read the failed
   run's step output, so the version goes into the event data: `claim_due_ical_feeds` (scheduler)
   and `request_ical_sync` (web Sync now) also return the feed's `sync_version`, both senders put it
   in `data.sync_version`, and `runFeedSyncFailure` passes that version to
   `record_ical_fetch_failure` instead of the reloaded one. A newer successful apply (or a time zone
   reset) since the claim moves `sync_version`, so the failure records nothing. An event without a
   numeric `sync_version` (one sent before this deploy) keeps today's behaviour (the reloaded
   version) for one release.
5. **Warn when a UID becomes unreadable.** An event whose UID is empty or longer than 1000
   characters counts as `noUid`; its old row cannot be kept (no UID to match) and is deleted
   silently. Fix: the `apply` decision carries `unreadableEvents = parsed.skipped.noUid`, and
   `sync_blocked_dates` gains `unreadable_events integer default 0`; when it is greater than 0 the
   feed gets a `last_error` warning and `etag`/`content_hash` are stored as null (the same LANDMINE
   as `keep_uids`: storing them would let the next `mark_ical_unchanged` clear the warning while
   the feed is still unreadable). Wording: with kept UIDs the existing sentence stays
   ("Some events in this calendar could not be read; their previous dates are kept."); with only
   unreadable UIDs the sentence is "Some events in this calendar could not be read." (the "previous
   dates are kept" clause would be false there, because those rows cannot be kept). Unit test.
6. **Eval needle.** `evals/tenant-agent/cases/availability.ts` case `availability-no-guest-count`
   has `mustNotInclude: ["how many guests"]`, which fails the desired reply "Yes, it is free. How
   many guests will be staying so I can give you a price?". Drop that `mustNotInclude`;
   `toolsCalled: [CHECK_AVAILABILITY]` already proves the agent checked first. Also reword its
   `description` (it says "no counter-question", which is no longer what is checked).

Rules: new migrations only (never edit an applied one), no em-dashes anywhere, never log the feed
URL (only `describeFeedUrl`).

## Relevant Files

Use these files to resolve the chore:

- `README.md`, `AGENTS.md`, `.adw/project.md` - conventions, commands, protected actions.
- `docs/design/multi-tenant.md` - D5 (availability) and D7 (iCal sync) that these functions implement.
- `docs/conditional-docs.md` - doc index; the `supabase` and `apps/guest-communication-agent`
  entries for `tenant-agent-availability-quote.md` name `private.unit_busy_runs` and
  `private.unit_busy_ranges_raw` and must also name `private.unit_busy_rows`.
- `apps/guest-communication-agent/AGENTS.md`, `apps/web/AGENTS.md`, `supabase/` app docs - workspace rules.
- `supabase/migrations/20261216203321_availability_quote.sql` - `unit_busy_ranges`,
  `public_busy_days` (read `private.unit_busy_ranges_raw`, unchanged here).
- `supabase/migrations/20261216225247_availability_quote_follow_ups.sql` - current
  `private.unit_busy_runs` (lines 21-38) and `private.unit_busy_ranges_raw` (lines 100-125); the
  bodies to carry over into the new migration. Never edit this file.
- `supabase/migrations/20261216222300_ical_sync_fail_closed.sql` - current `sync_blocked_dates`
  (with `keep_uids`), `mark_ical_unchanged`, `record_ical_empty_hold`, `record_ical_fetch_failure`
  (the `return false` when not found, the `return v_queued > 0`). Never edit this file.
- `supabase/migrations/20261216194421_ical_import_sync.sql` - current `request_ical_sync` and
  `claim_due_ical_feeds` (return types, comments, grants). Never edit this file.
- `supabase/tests/check_availability.test.sql`, `supabase/tests/unit_busy_ranges.test.sql`,
  `supabase/tests/public_busy_days.test.sql`, `supabase/tests/availability_isolation.test.sql`
  (privilege checks on the private functions) - patterns for the new single-source test.
- `supabase/tests/ical_sync_jobs.test.sql` - asserts `record_ical_fetch_failure` returns `false` for
  a moved version and for a removed feed (lines ~123-130 and ~189-194), `mark_ical_unchanged` with
  `lives_ok`, the claim result columns, and the grant list with function signatures.
- `supabase/tests/ical_feed.test.sql` - calls `request_ical_sync` (result columns).
- `supabase/tests/sync_blocked_dates.test.sql` - `keep_uids` warning tests to model the
  `unreadable_events` test on.
- `supabase/app_docs/ical-import-schema.md` - says `blocked_date` is read by `unit_busy_runs` and
  `unit_busy_ranges_raw` (lines 91-93) and lists function signatures and return values.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - lines 28-29 and 69
  tell M4 to add bookings to the raw ranges; Testing section.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md` - steps 4-5 (fenced writes, log
  line), the `onFailure` paragraph, the Testing section.
- `apps/web/app_docs/unit-calendars.md` - Sync now (the event data now carries `sync_version`).
- `apps/guest-communication-agent/src/ical/ical-feed-sync.ts` - `applyDecision`,
  `runFeedSync`, `runFeedSyncFailure`, `onFailure`.
- `apps/guest-communication-agent/src/ical/ical-db.ts` - `ClaimedFeed`, `claimDueIcalFeeds`,
  `syncBlockedDates`, `markIcalUnchanged`, `recordIcalEmptyHold`, `recordIcalFetchFailure`.
- `apps/guest-communication-agent/src/ical/events.ts` - `IcalFeedSyncData` (LANDMINE: same shape as
  `apps/web/src/lib/ical-events.ts`).
- `apps/guest-communication-agent/src/ical/ical-scheduler.ts` - `toSyncEvents` builds the event data.
- `apps/guest-communication-agent/src/ical/sync-decision.ts` - `SyncDecision` `apply` variant.
- `apps/guest-communication-agent/src/ical/parse-feed.ts` - `noUid` count (lines 276-281), unchanged.
- `apps/guest-communication-agent/tests/ical/ical-feed-sync.unit.test.ts`,
  `tests/ical/sync-decision.unit.test.ts`, `tests/ical/ical-scheduler.unit.test.ts` - unit tests to extend.
- `apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts` - the eval case (item 6).
- `apps/guest-communication-agent/evals/tenant-agent/fixture-store.ts` - comment at line 59 names
  `private.unit_busy_runs`; keep it accurate.
- `apps/web/src/lib/ical-feeds.ts` (`requestIcalSync`), `apps/web/src/lib/ical-events.ts`
  (`notifyIcalSync`, `IcalFeedSyncEvent`), `apps/web/src/app/dashboard/units/[unitId]/calendars/actions.ts`
  (passes the result on), and their tests `apps/web/src/lib/ical-feeds.unit.test.ts`,
  `apps/web/src/lib/ical-events.unit.test.ts`,
  `apps/web/src/app/dashboard/units/[unitId]/calendars/actions.unit.test.ts`.

### New Files

- `supabase/migrations/<timestamp>_busy_rows_single_source.sql` - created with
  `yarn supabase migration new busy_rows_single_source`.
- `supabase/tests/unit_busy_rows.test.sql` - the single-source pgTAP test.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before editing

- Read `apps/guest-communication-agent/AGENTS.md`, `apps/web/AGENTS.md`, the two availability /
  iCal app docs and the three migrations named above, so every replaced function keeps its exact
  body, comment, revokes and grants except for the change described here.

### 2. Create the migration

- Run `yarn supabase migration new busy_rows_single_source` and write the file. Header comment
  listing the parts below with issue #128 and D5 / D7. No em-dashes.
- **2a. `private.unit_busy_rows`** (new, `language sql stable security definer set search_path = ''`):
  ```sql
  select b.start_date, b.end_date
  from public.blocked_date b
  where b.property_unit_id = p_unit_id
    and b.start_date < p_to
    and b.end_date > p_from
  ```
  Comment above it: the single source of busy rows; M4 adds the `booking` rows with status hold or
  confirmed here with a `union all` and the same predicate on the plain columns (so its
  `(property_unit_id, start_date)` btree serves it); every busy read goes through this function.
  `comment on function` with issue #128. `revoke all ... from public, anon, authenticated`.
- **2b. `private.unit_busy_runs`** (`create or replace`, same signature and return): the `merged`
  CTE reads `from private.unit_busy_rows(p_unit_id, p_from, 'infinity'::date) b` instead of
  `public.blocked_date`. Rest unchanged. Comment: only the lower side filters (`end_date > p_from`),
  so a chain past the stay's end still merges; a chain that ends exactly on `p_from` before a
  block starting on `p_from` is no longer merged into the run's start, which does not change
  `available` or the run's `end_date` (the first free day). Update the `comment on function`
  (drop "Every row of the unit is merged"). Re-run the revoke.
- **2c. `private.unit_busy_ranges_raw`** (`create or replace`): the `merged` CTE reads
  `from private.unit_busy_rows(p_unit_id, p_from, p_to) b` (no own predicate). Clip and order
  unchanged. Re-run the revoke.
- **2d. `public.record_ical_fetch_failure(uuid, text, integer, bigint)`** (`create or replace`,
  same return type `boolean`): body identical except `if not found then return null; end if;`.
  Update the `comment on function`: "Returns null and writes nothing when the feed is gone or
  sync_version differs from expected_version; otherwise true when it queued the email, false when
  not." Re-apply revoke and `grant execute ... to service_role`.
- **2e. `public.mark_ical_unchanged(uuid, bigint)`**: return type changes, so `drop function` then
  `create function ... returns boolean language sql`: same `update ... where ...` followed by
  `returning true`, wrapped so no row gives `false`:
  `with u as (update ... returning 1) select exists (select 1 from u);`. Comment: true when written,
  false when the feed is gone or the version moved. Revoke from public, anon, authenticated; grant
  to service_role.
- **2f. `public.sync_blocked_dates`**: signature changes, so `drop function
public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[])` and create it with an extra
  last parameter `unreadable_events integer default 0`. Body identical except: compute
  `v_warn boolean := cardinality(v_keep) > 0 or coalesce(unreadable_events, 0) > 0`; `etag` and
  `content_hash` are null when `v_warn`; `last_error` is
  `case when cardinality(v_keep) > 0 then 'Some events in this calendar could not be read; their previous dates are kept.' when coalesce(sync_blocked_dates.unreadable_events, 0) > 0 then 'Some events in this calendar could not be read.' else null end`.
  Keep the LANDMINE comment, extended to unreadable events. New `comment on function` naming
  `unreadable_events` (issue #128). Revoke from public, anon, authenticated; grant to service_role.
- **2g. `public.claim_due_ical_feeds(integer)`**: return type changes, so drop and create with
  `returns table (id uuid, source text, slot text, sync_version bigint)`, `returning f.id, f.source,
private.ical_sync_slot(due.next_sync_at), f.sync_version`. Comment mentions `sync_version` (the
  fence for the run's `onFailure`). Same revoke / grant to service_role.
- **2h. `public.request_ical_sync(uuid)`**: drop and create with
  `returns table (source text, slot text, sync_version bigint)`, returning `f.sync_version` too.
  Same comment plus the new column; revoke all from public, grant execute to `authenticated` only
  (as before; check the original grants and copy them exactly).

### 3. pgTAP

- New `supabase/tests/unit_busy_rows.test.sql` (model on `check_availability.test.sql`: `begin`,
  `plan(n)`, `tests.seed_two_tenants()`, a `tests.local_day` helper, `rollback`):
  - Before stubbing: a `blocked_date` row for unit A `[local_day(10), local_day(12))` appears in
    `private.unit_busy_rows(unit A, local_day(0), local_day(30))`, and a row for unit B does not;
    a row that ends on or before `p_from` is not returned (`end_date > p_from`).
  - Single source proof: inside the test transaction (as the superuser running the tests)
    `create or replace function private.unit_busy_rows(...)` with a body that returns the
    `blocked_date` select `union all` a fixed row `(local_day(40), local_day(43))` for unit A (this
    stands for M4's booking rows). Then as owner A: `check_availability(unit A, local_day(41),
local_day(42))` has `available = false` and `overlapping = [{start_date: local_day(40),
end_date: local_day(43)}]`; `unit_busy_ranges(unit A, local_day(30), local_day(60))` contains
    `(local_day(40), local_day(43))`; and as anon `public_busy_days(unit A, local_day(30),
local_day(60))` contains the days 40, 41, 42 (not 43). This test fails on the old code, where
    either reader bypasses `unit_busy_rows`.
  - Privileges: `authenticated` and `anon` cannot execute `private.unit_busy_rows(uuid, date, date)`.
- `supabase/tests/check_availability.test.sql`: add a case where the stay starts inside a run whose
  rows chain past the stay's check-out (already covered by `chain-1`/`chain-2`; confirm it still
  passes) and a row of the unit that ended long before the stay does not change the result.
- `supabase/tests/ical_sync_jobs.test.sql`:
  - The moved-version and removed-feed `record_ical_fetch_failure` assertions now expect `null`
    ("records nothing and returns null"). This is the new contract of item 3, not a weakened test:
    `false` keeps meaning "written, no email" and the "a failure with a recent success queues no
    email" (`false`) assertion stays.
  - `mark_ical_unchanged` with a moved version: replace the `lives_ok` with `is(..., false, ...)`;
    add one `is(..., true, ...)` for a matching version (put it after the fenced block so the
    "left feed A's health untouched" comparison still holds, or on feed B).
  - The claim assertion: add the `sync_version` column to the `results_eq` (the seeded version).
  - The grant list: replace `'public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[])'`
    with `'public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[], integer)'`.
  - Update `plan(n)` to the new count.
- `supabase/tests/sync_blocked_dates.test.sql`: add, next to the `keep_uids` tests,
  `unreadable_events => 1` with no `keep_uids`: the old rows missing from the fetch are deleted,
  `last_error = 'Some events in this calendar could not be read.'`, `etag` and `content_hash` are
  null; and with `unreadable_events => 0` the health is clean (null `last_error`, etag stored).
  Update any signature string and `plan(n)`.
- `supabase/tests/ical_feed.test.sql`: where `request_ical_sync` results are compared, add the
  `sync_version` column. `grep -rn "sync_blocked_dates(uuid\|request_ical_sync\|claim_due_ical_feeds"
supabase/tests` and fix every other signature or column list it finds.

### 4. Agent: database wrappers (`apps/guest-communication-agent/src/ical/ical-db.ts`)

- `ClaimedFeed` gains `syncVersion: number`; `claimDueIcalFeeds` maps `row.sync_version` with
  `Number(...)`.
- `markIcalUnchanged` returns `Promise<boolean>` (`data === true`).
- `recordIcalEmptyHold` returns `Promise<number | null>` (`data` or null).
- `recordIcalFetchFailure` returns `Promise<boolean | null>` (null = nothing written).
- `syncBlockedDates` takes a trailing `unreadableEvents: number` and sends `unreadable_events`.
- Update the comment above the three health writes: they return a value telling whether they wrote.

### 5. Agent: decision and sync (`sync-decision.ts`, `ical-feed-sync.ts`, `events.ts`, `ical-scheduler.ts`)

- `sync-decision.ts`: the `apply` variant gains `unreadableEvents: number`, set to
  `parsed.skipped.noUid`. The empty-hold rule is unchanged (an all-unreadable fetch of a feed with
  dates is still held as empty, which keeps the dates rather than freeing them).
- `ical-feed-sync.ts` `applyDecision`: `unchanged` returns `"stale"` when `markIcalUnchanged`
  returned false; `empty_hold` returns `"stale"` when `recordIcalEmptyHold` returned null;
  `failure` returns `"stale"` when `recordIcalFetchFailure` returned null; `apply` passes
  `decision.unreadableEvents`. Update the comment ("a fenced health write is a silent no-op" is no
  longer true: it is logged `stale`). The log line keeps its shape and never prints the URL.
- `events.ts`: `IcalFeedSyncData` gains `sync_version?: number` (optional: events sent before this
  deploy lack it). Extend the LANDMINE comment.
- `ical-scheduler.ts` `toSyncEvents`: `data: { ical_feed_id, source, sync_version: row.syncVersion }`.
- `runFeedSyncFailure(feedId, expectedVersion: number | null, deps)`: loads the feed (for
  `consecutiveFailures` and the log label), passes `expectedVersion ?? feed.syncVersion` to
  `recordIcalFetchFailure`; when it returns null, logs `[ical] <label> run_failed_stale` and
  returns `{ status: "skipped", reason: "stale" }`; else logs `run_failed` and returns
  `{ status: "recorded" }`. The step still returns only a small value, never the feed or URL.
  `FeedSyncFailureResult` gains the `stale` reason.
- `onFailure`: read `sync_version` from `event.data.event.data`; pass it when it is a safe integer,
  else null. Update the header comment of the file.

### 6. Web: Sync now carries the version

- `apps/web/src/lib/ical-feeds.ts` `requestIcalSync`: row type and `SyncResult` gain
  `syncVersion: number` (from `sync_version`, `Number(...)`).
- `apps/web/src/lib/ical-events.ts`: `IcalFeedSyncEvent.data` gains `sync_version: number`;
  `notifyIcalSync` takes `syncVersion` and sends it. Update the LANDMINE comment.
- `apps/web/src/app/dashboard/units/[unitId]/calendars/actions.ts`: pass `result.syncVersion`.
- Update `ical-feeds.unit.test.ts`, `ical-events.unit.test.ts` and `actions.unit.test.ts` so their
  RPC fakes return `sync_version` and they assert the event data carries it.

### 7. Agent unit tests

- `tests/ical/ical-feed-sync.unit.test.ts`:
  - Default fakes return the "written" values (`markIcalUnchanged` true, `recordIcalEmptyHold` 1,
    `recordIcalFetchFailure` false).
  - New: a fenced `unchanged` (fake returns false), `empty_hold` (null) and `failure` (null) each
    return `{ status: "done", action: "stale", events: 0 }` and log `stale`, never the decision's
    action. A failure that wrote but queued no email (false) still logs `failure`.
  - New: an apply whose parse has `noUid: 1` passes `unreadableEvents = 1` to `syncBlockedDates`.
  - `runFeedSyncFailure`: passes the event's version (e.g. 3) even when the reloaded feed has
    version 4; with `null` it passes the reloaded version; when the fake returns null it returns
    `{ status: "skipped", reason: "stale" }` and the log has no URL.
- `tests/ical/sync-decision.unit.test.ts`: an apply carries `unreadableEvents` equal to
  `skipped.noUid` (0 for a clean fetch, 2 when two events lack a readable UID).
- `tests/ical/ical-scheduler.unit.test.ts`: `toSyncEvents` puts `sync_version` in the data.
- `tests/ical/parse-feed.unit.test.ts`: add a case that a UID longer than 1000 characters (and an
  all-whitespace UID) counts as `noUid` and is not in `events` or `invalidUids`.

### 8. Eval needle

- `evals/tenant-agent/cases/availability.ts`, case `availability-no-guest-count`: remove the
  `mustNotInclude: ["how many guests"]` line; change the `description` to
  "One room: dates without a guest count; the agent checks availability first." Do not touch
  `evals/baseline.json` and do not run the paid eval.

### 9. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: add issue #128's
  spec to Specifications; replace lines 28-29 and the Extension points note (line 69) so they say
  that `private.unit_busy_rows(unit_id, from, to)` is the single source of busy rows, read by both
  `private.unit_busy_runs` (with `to = 'infinity'`, so only `end_date > from` filters) and
  `private.unit_busy_ranges_raw`, and that M4 adds `booking` rows (hold or confirmed) only there,
  with the `start_date < p_to and end_date > p_from` predicate. Add `unit_busy_rows.test.sql` to
  Testing. Mention the eval needle removal in one line.
- `supabase/app_docs/ical-import-schema.md`: lines 91-93 now say `blocked_date` is read only by
  `private.unit_busy_rows`; update the function table / text for `sync_blocked_dates`
  (`unreadable_events`), `mark_ical_unchanged` (boolean), `record_ical_fetch_failure` (null when
  nothing written), `claim_due_ical_feeds` and `request_ical_sync` (`sync_version`).
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: step 4 (a fenced health write is
  now logged `stale`), the `onFailure` paragraph (fenced by the event's `sync_version`, skipped as
  `stale`, legacy events without it), the unreadable UID warning, Testing.
- `apps/web/app_docs/unit-calendars.md`: Sync now's event data carries `sync_version`.
- `docs/conditional-docs.md`: in both `tenant-agent-availability-quote.md` entries add
  `private.unit_busy_rows` to the conditions that name `private.unit_busy_runs`.
- `apps/guest-communication-agent/evals/tenant-agent/fixture-store.ts` line 59: the comment may
  keep naming `private.unit_busy_runs` (still true); no change unless it now misleads.
- Check every touched file for em-dashes: `grep -rn $'\xe2\x80\x94' <files>` (the escape, never the literal character) must print nothing.

### 10. Validation

- Run every command in `Validation Commands` in order and fix what fails without weakening any
  rule, type, policy or test.

## Test Coverage

- `supabase/tests/unit_busy_rows.test.sql` (pgTAP): stubbing `private.unit_busy_rows` with an extra
  row makes it appear in `check_availability`, `unit_busy_ranges` and `public_busy_days`; fails
  today because the readers select `blocked_date` directly (catches the M4 divergence). Also covers
  the `end_date > p_from` filter and the private grants.
- `supabase/tests/ical_sync_jobs.test.sql` (pgTAP): `record_ical_fetch_failure` returns null (not
  false) when fenced and `mark_ical_unchanged` returns false / true; `claim_due_ical_feeds`
  returns `sync_version`. Nothing today distinguishes "fenced" from "written, no email".
- `supabase/tests/sync_blocked_dates.test.sql` (pgTAP): `unreadable_events > 0` sets the warning
  and nulls etag/hash; today an unreadable UID frees its row with no warning.
- `apps/guest-communication-agent/tests/ical/ical-feed-sync.unit.test.ts` (Vitest unit): fenced
  health writes log `stale`; `runFeedSyncFailure` uses the event's version, not the reloaded one;
  `unreadableEvents` reaches `syncBlockedDates`.
- `apps/guest-communication-agent/tests/ical/sync-decision.unit.test.ts`,
  `ical-scheduler.unit.test.ts`, `parse-feed.unit.test.ts` (Vitest unit): the decision carries the
  `noUid` count, the scheduler event carries `sync_version`, overlong or blank UIDs are `noUid`.
- `apps/web/src/lib/ical-feeds.unit.test.ts`, `ical-events.unit.test.ts`,
  `calendars/actions.unit.test.ts` (Vitest unit): Sync now sends `sync_version`.
- Eval needle (item 6): no test needed: it is a test-data change to the paid eval, which the test
  phase never runs; the offline smoke test still loads the case file and type-checks it.
- No E2E and no review screenshots: no user-visible page changes (the host sees a new
  `last_error` sentence through the existing calendar status, which is reviewed from the diff).

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - the changed wrappers, decision type, event data and web action types compile.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint rules in both apps.
- `yarn prettier --check .` - formatting of TS, SQL-adjacent docs and the spec.
- `yarn knip` - no unused export left behind (for example an old result type).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - Vitest unit tests, including the eval offline smoke test.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps build.
- `yarn supabase start` - local stack for the database checks (idempotent; local only).
- `yarn supabase db reset` - applies every migration, including the new one, from scratch on the local database.
- `yarn supabase test db` - all pgTAP tests, including `unit_busy_rows.test.sql` and the updated iCal tests.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - re-run with the stack up so the integration tests run instead of skipping.

## Notes

- Commit as a multi-workspace change: Conventional Commits with no scope (for example
  `fix: one source of busy rows, honest iCal sync log and fenced onFailure`). No
  `Co-Authored-By` line. Never `--no-verify`.
- Never run `supabase` with `--linked` or `--db-url`, never a dev server, never the paid eval.
- `private.unit_busy_rows` is `security definer` with `search_path = ''`, so Postgres does not
  inline it into its callers; the predicate is evaluated inside it with real parameter values, so
  `blocked_date_unit_start_idx (property_unit_id, start_date)` still serves `start_date < p_to`.
  For `unit_busy_runs` (`p_to = 'infinity'`) the btree gives only the unit prefix and
  `end_date > p_from` is a filter on those rows; it cuts the rows merged, which is the point of
  item 2. If M4's `booking` keeps a long history, a `(property_unit_id, end_date)` index can be
  added then; not part of this chore.
- Trade-off in item 4: the fence version is the one read at claim (or Sync now), not the one the
  run's first step read. Any apply or time zone reset between the claim and `onFailure` moves
  `sync_version`, so the failure is skipped; that is the intended direction (a newer success must
  win). The next scheduled sync still runs because the claim already moved `next_sync_at`.
- The `sync_version` in the event data does not change the event id
  (`ical-<feed_id>-<slot>`), so dedupe between the scheduler and Sync now is unchanged.
- The issue says "the same `last_error` warning as for invalid events". The existing sentence ends
  "their previous dates are kept", which is false for unreadable UIDs (their rows are deleted), so
  this plan uses the same mechanism (warning, etag and hash cleared) with the honest sentence
  "Some events in this calendar could not be read." when only unreadable UIDs are present.
