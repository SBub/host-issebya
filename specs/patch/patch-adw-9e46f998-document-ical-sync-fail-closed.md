# Patch: Document the iCal sync fail-closed fixes (spec step 8)

## Metadata

adw_id: `9e46f998`
review_change_request: `Issue #1: Spec step 8 (Documentation) was not done. git diff origin/develop --stat touches none of apps/guest-communication-agent/app_docs/ical-import-sync.md, supabase/app_docs/ical-import-schema.md or docs/conditional-docs.md. The docs as they stand contradict the code (midnight rounding rule; no keep_uids, warning sentence, expected_version on the three health functions, new log fields, timezone trigger version bump with next_sync_at = now(), check_in_time trigger; conditional-docs.md lacks property_unit_check_in_resets_ical_cache and private.reset_unit_ical_feed_cache). Docs only, no code, SQL or test changes, no em-dashes. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-117-adw-9e46f998-sdlc_planner-fix-ical-sync-follow-ups.md`
**Issue:** Step 8 (Documentation) was skipped. The code and migration
`supabase/migrations/20261216222300_ical_sync_fail_closed.sql` shipped the check-in end rounding
rule, kept rows for unreadable events (`keep_uids` plus a warning), the `expected_version` fence on
`mark_ical_unchanged`, `record_ical_empty_hold` and `record_ical_fetch_failure`, the longer log
line, the timezone trigger's version bump and `next_sync_at = now()`, and the new `check_in_time`
trigger. The two feature docs and the docs index still describe the old behaviour (the agent doc
even states the midnight rule the fix replaced).
**Solution:** Docs-only edits to the three files, describing the code as it now stands. No code,
SQL or test changes. No em-dashes anywhere.

## Files to Modify

Use these files to implement the patch:

- `apps/guest-communication-agent/app_docs/ical-import-sync.md`
- `supabase/app_docs/ical-import-schema.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update `apps/guest-communication-agent/app_docs/ical-import-sync.md`

Source of truth: `src/ical/parse-feed.ts`, `src/ical/sync-decision.ts`, `src/ical/ical-db.ts`,
`src/ical/ical-feed-sync.ts`.

- **Specifications** list: append `specs/issue-117-adw-9e46f998-sdlc_planner-fix-ical-sync-follow-ups.md`
  and `specs/patch/patch-adw-9e46f998-document-ical-sync-fail-closed.md`.
- **How sync works**, item 3: the feed is loaded with its unit's `check_in_time` too (passed to the
  parser), and the `sync_version` it reads is carried through every decision, not only `apply`.
- **How sync works**, item 4: every one of the four calls carries that version as
  `expected_version`. `sync_blocked_dates` also gets `keep_uids` (the decision's `keepUids`). A
  stale `mark_ical_unchanged`, `record_ical_empty_hold` or `record_ical_fetch_failure` writes
  nothing (no counters, no `last_error`, no `next_sync_at`, no email). `runFeedSyncFailure` passes
  the `sync_version` of the feed it just loaded.
- **How sync works**, item 5: the log line becomes
  `[ical] <host> #<hash> <action> events=<n> recurring_ignored=<n> old_ignored=<n> invalid=<n> cancelled=<n> no_uid=<n>`
  (never the URL).
- **Safety rules**: add a bullet: events that cannot be read (bad dates) but carry a UID keep their
  previous rows (`keepUids` / `keep_uids`), and the feed shows the warning "Some events in this
  calendar could not be read; their previous dates are kept." while `etag` and `content_hash` are
  cleared so the next fetch re-parses. A valid duplicate of the same UID wins. On the empty-hold
  bullet: a feed is "empty" only when it has no valid and no invalid events; an all-invalid feed
  applies with every UID kept instead of being held. On the timezone bullet: it also bumps
  `sync_version` and sets `next_sync_at = now()`, so an in-flight run ends `stale` and the feed
  re-syncs at once; a unit's `check_in_time` change does the same for that unit's feeds.
- **Parsing rules**: replace lines 118 to 120 (the midnight rule) with the check-in rule: a
  date-time end rounds up to the next day only when its local time is later than the unit's
  `property_unit.check_in_time` (15:00 when null or unreadable). An end at or before check-in keeps
  its date, so the check-out day stays free. Example: in Lisbon, `[2027-01-10 16:00, 2027-01-12 11:00)`
  blocks `2027-01-10` to `2027-01-12` (exclusive), while an 18:00 end blocks through the 12th
  (exclusive end `2027-01-13`). The `DURATION` path follows the same rule. Also add to the impossible
  date bullet that the event's UID, when known, is reported in `invalidUids`.
- **Testing**: add a bullet for issue #117: `parse-feed.unit.test.ts` (11:00, exactly check-in,
  18:00, 00:00 ends, a custom `checkInTime`, a UTC end in Berlin, `invalidUids` and the valid
  duplicate case), `sync-decision.unit.test.ts` (`keepUids`, all-invalid applies instead of
  `empty_hold`), `ical-feed-sync.unit.test.ts` (`keepUids` and the version reach every write,
  `runFeedSyncFailure` passes the version, the log shows `invalid`, `cancelled`, `no_uid`). Link
  `specs/issue-117-adw-9e46f998-sdlc_planner-fix-ical-sync-follow-ups.md`.

### Step 2: Update `supabase/app_docs/ical-import-schema.md`

Source of truth: `supabase/migrations/20261216222300_ical_sync_fail_closed.sql`.

- **Specifications** list: append the issue #117 plan and this patch.
- **Overview** migrations sentence: add `supabase/migrations/20261216222300_ical_sync_fail_closed.sql`.
- **`ical_feed` columns table**, `sync_version` row: it is the fencing token of every sync write,
  +1 on every apply and on a cache reset (fit the table width; prettier reformats it).
- **Functions table**: rows become
  `sync_blocked_dates(feed_id, events, etag, content_hash, expected_version, keep_uids default '{}')`,
  `mark_ical_unchanged(feed_id, expected_version)`, `record_ical_empty_hold(feed_id, expected_version)`,
  `record_ical_fetch_failure(feed_id, error, retry_in_minutes, expected_version)`. Add one line under
  it with the exact signatures: `sync_blocked_dates(uuid, jsonb, text, text, bigint, text[])`,
  `mark_ical_unchanged(uuid, bigint)`, `record_ical_empty_hold(uuid, bigint)`,
  `record_ical_fetch_failure(uuid, text, integer, bigint)`; the older signatures are dropped.
- **`sync_blocked_dates` bullet**: events whose UID is in `keep_uids` are never upserted (even when
  also in `events`) nor deleted. When `keep_uids` is not empty, `etag` and `content_hash` are set to
  null and `last_error` to "Some events in this calendar could not be read; their previous dates are
  kept."; otherwise `last_error = null` as before. A later apply without `keep_uids` deletes the
  kept rows and clears the warning. Replace "The 4-argument version is dropped" with the 5-argument
  version being dropped (a 5-argument call still works through the default).
- **Health function bullets**: each of `mark_ical_unchanged`, `record_ical_empty_hold`,
  `record_ical_fetch_failure` writes only when `sync_version = expected_version`; otherwise nothing
  changes: `record_ical_empty_hold` returns null, `record_ical_fetch_failure` returns false and
  queues no email.
- **Timezone change section** (rename "Timezone and check-in changes"): `private.reset_ical_feed_cache()`
  now also sets `sync_version = sync_version + 1` and `next_sync_at = now()`, so an in-flight apply
  from before the change is `stale` and the feed re-syncs at the next scheduler tick. Add the
  `property_unit_check_in_resets_ical_cache` trigger (`after update of check_in_time on
public.property_unit`, only when the value changes) running `private.reset_unit_ical_feed_cache()`
  (`security definer`, `search_path = ''`, no grant), which applies the same four assignments to
  that unit's feeds only, because the end rounding depends on the check-in time.
- **Tests section**: `sync_blocked_dates.test.sql` adds kept UIDs, the warning and its clearing, a
  kept UID also in `events`, stale with `keep_uids`; `ical_sync_jobs.test.sql` adds the stale
  version cases of the three health functions (no write, null, false, no outbox row) and the new
  grant signatures; `ical_timezone_change.test.sql` adds the version bump and `next_sync_at`, the
  in-flight `stale` apply, the `check_in_time` trigger and its function not executable by
  `authenticated` or `anon`.

### Step 3: Update `docs/conditional-docs.md`

- Line 83 (the schema doc's trigger condition): append ``, `private.reset_unit_ical_feed_cache` or
the `property_unit_check_in_resets_ical_cache` trigger`` (keep one sentence: replace the final
  " or the `property_timezone_resets_ical_cache` trigger" with ", the
  `property_timezone_resets_ical_cache` trigger, `private.reset_unit_ical_feed_cache` or the
  `property_unit_check_in_resets_ical_cache` trigger").
- Line 209 (the agent doc's condition): append ", the end rounding or check-in time rule" only if it
  is not already covered by "the parser"; otherwise leave it.

### Step 4: Format and check

- `yarn prettier --write apps/guest-communication-agent/app_docs/ical-import-sync.md supabase/app_docs/ical-import-schema.md docs/conditional-docs.md specs/patch/patch-adw-9e46f998-document-ical-sync-fail-closed.md`.
- Confirm no em-dash with the grep below.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - the edited docs are formatted.
- `yarn knip` - unchanged (docs only).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - unchanged, still green.
- `grep -n "local midnight" apps/guest-communication-agent/app_docs/ical-import-sync.md` - must print nothing.
- `grep -c "keep_uids\|expected_version\|reset_unit_ical_feed_cache\|property_unit_check_in_resets_ical_cache" supabase/app_docs/ical-import-schema.md` and `grep -n "property_unit_check_in_resets_ical_cache" docs/conditional-docs.md` - both find matches.
- `grep -rn $'\xe2\x80\x94' apps/guest-communication-agent/app_docs supabase/app_docs docs/conditional-docs.md specs/patch/patch-adw-9e46f998-*` - must print nothing.

## Patch Scope

**Lines of code to change:** about 70 lines of Markdown across three files, no code.
**Risk level:** low
**Testing required:** prettier, knip and the unchanged unit suite; grep checks that the old rule is
gone and the new names are documented.
