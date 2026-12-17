# Chore: iCal follow-ups: onFailure version from the run, old no-UID events, end_date index for M4, blocked_date doc

## Metadata

issue_number: `154`
adw_id: `fcfab212`
issue_json: `{"number":154,"title":"iCal follow-ups: onFailure version from the run, old no-UID events, end_date index for M4, blocked_date doc","body":"Follow-ups from the code review of PR #152 (issue #128), items 1 to 4, plus the doc fix of #153 folded in (owner decision 2026-12-17). Rules: new migrations only, no em-dashes, no paid runs."}`

## Chore Description

Four small follow-ups from the review of PR #152 (issue #128), plus the folded-in doc fix of #153.

1. **onFailure fences with the event's version, not the version the run read**
   (`apps/guest-communication-agent/src/ical/ical-feed-sync.ts:172`). The scheduler claims a feed at
   `sync_version` 5 and puts 5 in the event. If the host saves a new time zone (version 6) before the
   run loads the feed, the run reads 6. If the run then fails all its retries on a database error,
   `runFeedSyncFailure` fences `record_ical_fetch_failure` with 5, gets `null`, logs
   `run_failed_stale` and records nothing (no backoff, no "The calendar could not be synced.", no
   step toward the failing-feed email). Inngest's `onFailure` cannot read the failed run's step
   output, so the version the run read must be persisted in the database keyed by the Inngest run id.
   Chosen design (the issue's first option, smallest surface, no growing table, no new tenant table
   that would need its own isolation suite): two nullable columns on `ical_feed`,
   `sync_run_id text` and `sync_run_version bigint`, written by a new service-role function
   `record_ical_sync_run(feed_id, run_id, sync_version)` in the run's first step right after the
   feed is loaded, and read by a new service-role function `ical_sync_run_version(feed_id, run_id)`
   in `onFailure`. `onFailure` uses, in order: the run's recorded version (row matches the failed
   run's id), else the event's `sync_version`, else the reloaded feed's version. A later run of the
   same feed overwrites the columns, so the failed run finds no matching row and falls back to the
   event's version (the previous behaviour), which is safe.
2. **An old event without a UID warns forever** (`apps/guest-communication-agent/src/ical/parse-feed.ts:278`
   runs before the old-event check at `:313`). A 2024 event with no UID is counted as `noUid`, which
   becomes `unreadableEvents`, which makes `sync_blocked_dates` set "Some events in this calendar could
   not be read." and null `etag` / `content_hash`, so every sync re-applies and raises `sync_version`.
   Fix: a missing or overlong UID no longer ends the event's processing early; its dates are still
   read, and it counts as `old` when it is old, `noUid` otherwise (including when its dates cannot be
   read, so the current "no UID and no start" case stays `noUid`, never `invalid`). A no-UID event is
   never added to `events` or `invalidUids`.
3. **Index for M4**: `private.unit_busy_runs` calls `private.unit_busy_rows(p_unit_id, p_from, 'infinity')`,
   so `blocked_date_unit_start_idx (property_unit_id, start_date)` narrows only by unit and
   `end_date > p_from` is checked row by row. Add `blocked_date_unit_end_idx` on
   `blocked_date (property_unit_id, end_date)` in a new migration, and note in
   `tenant-agent-availability-quote.md` that M4's `booking` table needs the same index.
4. **Doc slip** (`supabase/app_docs/ical-import-schema.md:91`): it says `blocked_date` is read only by
   `private.unit_busy_rows`, but the host list (`apps/web/src/lib/ical-feeds.ts:118`,
   `loadUpcomingBlockedDates`, under the member's session and RLS) and the agent's
   `loadFeedForSync` (`apps/guest-communication-agent/src/ical/ical-db.ts:94`, the `hasBlockedDates`
   probe that feeds the empty-hold and keep-UID decisions, service role) read it directly. Say so, and
   that M4 bookings will not appear in the host's iCal list (it reads `blocked_date` only).
5. **#153**: in `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` the issue
   #128 paragraph ("The migration `supabase/migrations/20261217143203_busy_rows_single_source.sql`
   (issue #128) ...") sits between the second and third bullet of the issue #114 list. Move it, unchanged,
   below the "- `get_public_unit` gains `timezone` ..." bullet so the three #114 bullets stay together.

Rules: new migrations only (never edit `20261217143203_busy_rows_single_source.sql` or any applied
migration), no em-dash character anywhere (search with `grep -nP "\x{2014}"`), no paid runs (never
`yarn workspace guest-communication-agent eval`).

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md`, `AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`: rules (new migrations
  only, no em-dashes, comment style: landmines only, no narrative comments).
- `docs/design/multi-tenant.md`: D4 (the sync job uses the service role) and D7 (iCal import).
- `docs/conditional-docs.md`: index; the `ical-import-schema.md`, `ical-import-sync.md` and
  `tenant-agent-availability-quote.md` entries apply and must be updated.
- `apps/guest-communication-agent/src/ical/ical-feed-sync.ts`: `runFeedSync`, `checkFeed`,
  `runFeedSyncFailure`, `liveDeps`, the Inngest function and its `onFailure` (item 1).
- `apps/guest-communication-agent/src/ical/ical-db.ts`: service-role database helpers; add the two
  new RPC wrappers (item 1).
- `apps/guest-communication-agent/src/ical/parse-feed.ts`: the event loop (item 2).
- `apps/guest-communication-agent/src/ical/sync-decision.ts`: `unreadableEvents: parsed.skipped.noUid`
  (read only, explains why item 2 matters; no change).
- `apps/guest-communication-agent/tests/ical/ical-feed-sync.unit.test.ts`: `fakeDeps` and the
  `runFeedSyncFailure` tests (item 1).
- `apps/guest-communication-agent/tests/ical/parse-feed.unit.test.ts`: UID tests at lines 194 to 227
  (item 2).
- `supabase/migrations/20261216194421_ical_import_sync.sql`: `ical_feed` table, its grants
  (table `select, delete`, column `insert` on four columns to `authenticated`) and the service-role
  function pattern (`security definer`, `search_path = ''`, revoke from `public, anon, authenticated`,
  grant to `service_role`) to copy.
- `supabase/migrations/20261217143203_busy_rows_single_source.sql`: `unit_busy_rows` /
  `unit_busy_runs` and `blocked_date_unit_start_idx` (item 3, read only).
- `supabase/tests/ical_sync_jobs.test.sql`: existing pgTAP for the sync functions (model for the
  new test file).
- `supabase/tests/blocked_date.test.sql`: `select plan(15)`; add the index assertion (item 3).
- `supabase/app_docs/ical-import-schema.md`: columns table, RLS section (item 4), functions table
  (item 1).
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: the `onFailure` fence paragraph
  (lines 66 to 76), the `noUid` bullet (line 97) and the tests list (lines 177 to 183).
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: paragraph move (#153)
  and the M4 index note (item 3, near the "Extension points" bullet at line 99).
- `apps/web/src/lib/ical-feeds.ts`: `loadUpcomingBlockedDates` (read only; cited by item 4).

### New Files

- `supabase/migrations/<timestamp>_ical_sync_run_version.sql`: created with
  `yarn supabase migration new ical_sync_run_version` (timestamp generated by the CLI).
- `supabase/tests/ical_sync_run.test.sql`: pgTAP for the new columns and functions.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. New migration: run version columns, functions and the end_date index

- Run `yarn supabase migration new ical_sync_run_version` and write into the generated file:
  - `alter table public.ical_feed add column sync_run_id text, add column sync_run_version bigint;`
    with constraints `ical_feed_sync_run_id_length check (sync_run_id is null or char_length(sync_run_id) between 1 and 200)`
    and `ical_feed_sync_run_version_check check (sync_run_version is null or sync_run_version >= 0)`.
    Comment both columns: the Inngest run id of the latest per-feed sync run and the `sync_version`
    it read, the fence its `onFailure` uses (issue #154). Do not grant anything new on these columns
    to `authenticated`: the existing column-level insert grant already excludes them, there is no
    update privilege, and the table-level `select` makes them readable to members (harmless, no
    secret); say this in the doc.
  - `public.record_ical_sync_run(feed_id uuid, run_id text, sync_version bigint) returns boolean`,
    `language plpgsql`, `security definer`, `set search_path = ''`: raises when `run_id` is null or
    empty or `sync_version` is null or negative; `update public.ical_feed f set sync_run_id = run_id,
sync_run_version = sync_version where f.id = feed_id` (qualify the parameters with the function
    name to avoid ambiguity, e.g. `record_ical_sync_run.run_id`); returns `found`. It never touches
    `public.ical_feed.sync_version`, `next_sync_at` or any health column. Revoke all from
    `public, anon, authenticated`; grant execute to `service_role`. Comment the function.
  - `public.ical_sync_run_version(feed_id uuid, run_id text) returns bigint`, `language sql`,
    `stable`, `security definer`, `set search_path = ''`: `select f.sync_run_version from
public.ical_feed f where f.id = feed_id and f.sync_run_id = run_id`; null when the feed is gone
    or a later run overwrote the columns. Same revoke and grant. Comment it.
  - `create index blocked_date_unit_end_idx on public.blocked_date (property_unit_id, end_date);`
    with a comment: serves `private.unit_busy_runs`, which reads `private.unit_busy_rows` with an
    `'infinity'` upper bound so only `end_date > p_from` narrows (issue #154).
- Before writing, confirm no trigger on `ical_feed` reacts to an update of these columns other than
  `ical_feed_updated_at` (moddatetime) and `ical_feed_tenant_id_immutable`
  (`grep -rn "on public.ical_feed" supabase/migrations`).

### 2. pgTAP for the migration

- Create `supabase/tests/ical_sync_run.test.sql`, modelled on `supabase/tests/ical_sync_jobs.test.sql`
  (same seed helpers and role switching), in a transaction with `select plan(n)` and `finish()`:
  - `has_column` for `ical_feed.sync_run_id` and `sync_run_version`; both null on a new feed.
  - `has_function` with exact signatures `record_ical_sync_run(uuid, text, bigint)` and
    `ical_sync_run_version(uuid, text)`; both `security definer`.
  - As `service_role`: `record_ical_sync_run(feed, 'run-a', 5)` returns true and leaves
    `sync_version`, `next_sync_at`, `last_error` and `consecutive_failures` unchanged;
    `ical_sync_run_version(feed, 'run-a')` = 5; `ical_sync_run_version(feed, 'run-b')` is null;
    `record_ical_sync_run(feed, 'run-b', 6)` then `ical_sync_run_version(feed, 'run-a')` is null
    and `(feed, 'run-b')` = 6; an unknown feed id returns false / null; an empty run id and a
    negative version throw.
  - `anon` and `authenticated` (a member of the feed's tenant) cannot execute either function
    (`throws_ok` with `42501`), and a member cannot set `sync_run_id` on insert nor update it.
- In `supabase/tests/blocked_date.test.sql`: add
  `has_index('public', 'blocked_date', 'blocked_date_unit_end_idx', array['property_unit_id', 'end_date'], ...)`
  and raise `select plan(15)` to 16.

### 3. Agent database helpers (`ical-db.ts`)

- Add `recordIcalSyncRun(feedId: string, runId: string, syncVersion: number): Promise<boolean>`
  calling RPC `record_ical_sync_run` with `{ feed_id, run_id, sync_version }`, `fail(...)` on error,
  returns `data === true`.
- Add `loadIcalSyncRunVersion(feedId: string, runId: string): Promise<number | null>` calling RPC
  `ical_sync_run_version`; `fail(...)` on error; returns `null` when `data` is null, else
  `Number(data)` (bigint may arrive as string, as in `claimDueIcalFeeds`).
- Update the `ClaimedFeed.syncVersion` comment so it says it is the fallback fence of `onFailure`.

### 4. Per-feed sync and onFailure (`ical-feed-sync.ts`)

- `FeedSyncDeps` gains `recordSyncRun: typeof recordIcalSyncRun` and
  `loadRunVersion: typeof loadIcalSyncRunVersion`; wire both in `liveDeps`.
- `runFeedSync(feedId, runId, deps)`: `checkFeed(feedId, runId, deps)` calls
  `await deps.recordSyncRun(feedId, runId, feed.syncVersion)` right after a non-null `loadFeed` and
  before `deps.fetch`, inside the existing `fetch-and-parse` step (no new step; the return value
  stays only the decision and counts). A database error there throws like any other.
- `runFeedSyncFailure(feedId, runId: string | null, eventVersion: number | null, deps)`: inside the
  existing `record-run-failure` step, after the feed reload, `const runVersion = runId ? await
deps.loadRunVersion(feedId, runId) : null;` and fence with
  `runVersion ?? eventVersion ?? feed.syncVersion`. Keep the step returning only the short status.
- Inngest handler: destructure `runId` from the context and pass it to `runFeedSync`. `onFailure`:
  read `event.data.run_id` (the failed run's id on `inngest/function.failed`); pass it when it is a
  non-empty string, else `null`.
- Rewrite the header comment (lines 22 to 27) and the `runFeedSyncFailure` comment as plain facts:
  the run records the version it read under its run id; `onFailure` fences with that version, falls
  back to the event's `sync_version` when no row matches (the run failed before loading the feed or a
  later run replaced it), then to the reloaded version. Mark it LANDMINE that `onFailure` cannot read
  the run's step output. No narrative or dated wording.

### 5. Parser (`parse-feed.ts`)

- In the event loop, replace the early `continue` on a missing or overlong UID with a flag
  (`const missingUid = uidText.length === 0 || uidText.length > 1000;`), setting `uid` only when it is
  readable.
- Make the date failures of a no-UID event count as `noUid` (change `countInvalid` so it increments
  `skipped.noUid` when `missingUid`, else `skipped.invalid` plus the UID, as now). This also covers the
  `catch`.
- After the `end < oldBefore` check (old events still count `old`, whether or not they have a UID),
  `if (missingUid) { skipped.noUid += 1; continue; }` before adding to `byUid`.
- Recurring and cancelled checks stay first and unchanged.

### 6. Unit tests

- `tests/ical/parse-feed.unit.test.ts`: add "counts an old event without a UID as old, never as
  noUid": a 2024 event with no `UID` (and one with a blank UID) next to a readable future event; expect
  `skipped` to equal `{ ...NONE, old: 2 }`, `events` to hold only the readable one and `invalidUids`
  to be empty. Add "counts a recent event without a UID as noUid" for an event within the window (if
  not already covered by the test at line 200). Keep the test at line 194 passing unchanged
  (no UID and no start stays `noUid: 1`).
- `tests/ical/ical-feed-sync.unit.test.ts`:
  - `fakeDeps` gains `recordSyncRun: vi.fn(async () => true)` and
    `loadRunVersion: vi.fn(async (): Promise<number | null> => null)`; update every
    `runFeedSync(FEED_ID, deps)` call to `runFeedSync(FEED_ID, RUN_ID, deps)` and every
    `runFeedSyncFailure(FEED_ID, v, deps)` to `runFeedSyncFailure(FEED_ID, RUN_ID, v, deps)`
    (keep their assertions: with `loadRunVersion` returning null they exercise the event fallback).
  - New `runFeedSync` test: the run records `(FEED_ID, RUN_ID, 3)` once, before `fetch`
    (compare `invocationCallOrder`), inside the `fetch-and-parse` step; a removed feed records nothing.
  - New `runFeedSyncFailure` test "host saved before the run loaded the feed": event version 5,
    `loadRunVersion` returns 6, reloaded feed at 6; expect `recordIcalFetchFailure` fenced with 6 and
    `{ status: "recorded" }` (fails today: fenced with 5).
  - New test "host saved after the run loaded the feed": event version 5, `loadRunVersion` returns 5,
    reloaded feed at 6, `recordIcalFetchFailure` returns null; expect it fenced with 5,
    `{ status: "skipped", reason: "stale" }` and a `run_failed_stale` log line.
  - New test: no row for the run (`loadRunVersion` null) falls back to the event's version; a null
    run id never calls `loadRunVersion`.

### 7. Documentation

- `supabase/app_docs/ical-import-schema.md`: add the new migration to the Migrations line and this
  spec to Specifications; add `sync_run_id` and `sync_run_version` rows to the `ical_feed` table;
  add `blocked_date_unit_end_idx` to the `blocked_date` section; add both functions (with exact
  signatures `record_ical_sync_run(uuid, text, bigint)`, `ical_sync_run_version(uuid, text)`) to the
  functions table, caller `ical-feed-sync` first step / `onFailure`, grant `service_role`. Replace
  the "read only by `private.unit_busy_rows`" bullet: busy rows for availability and the public
  calendar are read only through `private.unit_busy_rows` (keep the existing explanation), but two
  readers read `blocked_date` directly: the host's calendar list in the dashboard
  (`apps/web/src/lib/ical-feeds.ts`, `loadUpcomingBlockedDates`, member session under RLS) and the
  agent's `loadFeedForSync` (`ical-db.ts`, service role, whether the feed has rows). State that M4
  bookings will therefore not appear in the host's iCal list.
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`: rewrite the `onFailure` fence
  paragraph (run records its read version under its Inngest run id in `fetch-and-parse`; `onFailure`
  reads it by `event.data.run_id`; fallbacks: event `sync_version`, then reloaded version); update the
  `noUid` bullet (an old event without a UID counts as `old`, so it never raises the warning); extend
  the tests list.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: (#153) move the
  paragraph starting "The migration `supabase/migrations/20261217143203_busy_rows_single_source.sql`
  (issue #128)" below the "- `get_public_unit` gains `timezone` ..." bullet, wording unchanged, with
  one blank line before and after it. Then add to the "Extension points" bullet (or right after the
  moved #128 paragraph) one sentence: `blocked_date_unit_end_idx (property_unit_id, end_date)`
  serves `unit_busy_runs`' `end_date > from` filter (issue #154), and M4's `booking` table needs the
  same `(property_unit_id, end_date)` index next to its `(property_unit_id, start_date)` one.
- `docs/conditional-docs.md`: in the `supabase/app_docs/ical-import-schema.md` entry, add
  `record_ical_sync_run` and `ical_sync_run_version` to the function list condition; in the
  `ical-import-sync.md` entry add a condition "When changing how `onFailure` fences a failed run".
- Run `yarn prettier --write .` and check `grep -rnP "\x{2014}" specs supabase apps/guest-communication-agent docs`
  prints nothing for the touched files.

### 8. Run the validation commands

- Run every command in `Validation Commands` below, in order, and fix any failure without weakening a
  test, type, rule or policy.

## Test Coverage

- `apps/guest-communication-agent/tests/ical/ical-feed-sync.unit.test.ts` (Vitest unit): "host saved
  before the run loaded the feed" catches a failure fenced with the event's stale version (today it
  ends `stale` and records nothing); "host saved after the run loaded the feed" proves a genuinely
  stale run still records nothing; the `runFeedSync` test proves the run records the version it read
  under its run id before fetching; the fallback test proves the event version is used when no row
  matches.
- `apps/guest-communication-agent/tests/ical/parse-feed.unit.test.ts` (Vitest unit): an old event
  without a UID counts as `old`, not `noUid` (today `noUid: 1`, which makes the warning permanent).
- `supabase/tests/ical_sync_run.test.sql` (pgTAP): the new columns and functions exist, are
  service-role only, write and read by run id, never move `sync_version` or the health columns, and a
  later run replaces the row.
- `supabase/tests/blocked_date.test.sql` (pgTAP): `blocked_date_unit_end_idx` exists on
  `(property_unit_id, end_date)`.
- Items 4 and #153 are documentation only: no test needed, they change no behaviour.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - new deps and signatures type-check.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint of the changed agent code.
- `yarn prettier --check .` - formatting of code, SQL-adjacent docs and this spec.
- `yarn knip` - no unused export (both new `ical-db.ts` helpers are used through `liveDeps`).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - the parser and per-feed sync unit tests.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the agent still builds.
- `yarn turbo run build` - unfiltered build, since `supabase/` changed.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration to the local database from scratch.
- `yarn supabase test db` - every pgTAP file, including `ical_sync_run.test.sql` and the updated `blocked_date.test.sql`.
- `grep -rnP "\x{2014}" specs/issue-154-adw-fcfab212-sdlc_planner-ical-review-follow-ups.md supabase apps/guest-communication-agent docs` - must print nothing (no em-dash rule).

## Notes

- Why columns on `ical_feed` instead of a `ical_sync_run` table: one row per feed, overwritten by
  each run, so nothing grows and no cleanup job is needed; a new table would need `tenant_id`, RLS and
  its own isolation tests (design rule) for a value only the service role uses. The per-feed singleton
  makes overlapping runs rare; when a later run overwrites the row, the failed run falls back to the
  event's version, which is exactly today's behaviour.
- The write happens inside `fetch-and-parse`; if that step retries, it rewrites the same run id with
  the freshly read version, which is the version the retried step's decision carries, so the fence
  stays correct.
- `onFailure` receives the failed run's id as `event.data.run_id` (`inngest` 4.15.0
  `FailureEventPayload`); the main handler's context exposes `runId`.
- Do not run `yarn workspace guest-communication-agent eval` (paid). Never start a dev server.
- Commits: `feat(db)`/`fix(db)` for the migration and pgTAP, `fix(guest-communication-agent)` for the
  agent, `docs:` for multi-workspace docs; no `Co-Authored-By` line (repository rule).
