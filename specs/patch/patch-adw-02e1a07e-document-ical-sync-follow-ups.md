# Patch: Document the iCal sync follow-up fixes (spec step 8)

## Metadata

adw_id: `02e1a07e`
review_change_request: `Issue #1: Spec step 8 (Documentation) is not implemented. The diff against origin/develop touches none of apps/guest-communication-agent/app_docs/ical-import-sync.md, supabase/app_docs/ical-import-schema.md or docs/conditional-docs.md, and none of them mentions sync_version, stale, singleton, onFailure, 6to4, Teredo or end rounding; docs/conditional-docs.md has no reference to private.reset_ical_feed_cache or the property timezone trigger. Update the three files to describe the code as it now stands. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-110-adw-02e1a07e-sdlc_planner-ical-sync-follow-up-fixes.md`
**Issue:** Step 8 (Documentation) of the spec was skipped. The code and migration
(`supabase/migrations/20261216210633_ical_sync_follow_ups.sql`) shipped the per-feed singleton, the
`sync_version` fence with the `stale` outcome, `onFailure` recording, the empty-counter reset on
unchanged, the timezone cache reset trigger, the new IPv6 refusals and the parser's impossible-date
and end-rounding rules, but the two feature docs and the docs index still describe the old
behaviour.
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

Source of truth: `src/ical/ical-feed-sync.ts`, `src/ical/sync-decision.ts`, `src/ical/address-guard.ts`,
`src/ical/parse-feed.ts`, `src/ical/ical-db.ts`.

- **How sync works**, item 2: add that the function is also a singleton per feed
  (`singleton: { key: "event.data.ical_feed_id", mode: "skip" }`): a second event for a feed whose
  run is in progress is skipped. Note it is best effort (two concurrency constraints is Inngest's
  maximum, marked LANDMINE in the code); the database fence is what makes a late apply safe.
- **How sync works**, item 3: the step also returns the feed's `sync_version` read with the feed
  (carried in the `apply` decision as `syncVersion`).
- **How sync works**, item 4: `sync_blocked_dates` is called with that version as
  `expected_version`; when the feed was applied since it was read, the database refuses the apply
  and writes nothing, and the run ends with the action `stale` (logged as `stale events=0`). The next
  scheduled sync fetches again.
- Paragraph after the list ("Fetch and parse errors are never thrown"): add that a run that still
  fails after its retries is recorded by `onFailure` (`runFeedSyncFailure`): it calls
  `record_ical_fetch_failure` with "The calendar could not be synced." (`RUN_FAILURE_MESSAGE`) and the
  backoff `failureBackoffMinutes(consecutive_failures + 1)`, so the feed backs off, shows the error
  and can reach the failing-feed email. The run's own error is never stored or logged; a feed gone
  meanwhile is skipped.
- **Safety rules**: on the `unchanged` bullet, add that it resets the empty counter
  (`consecutive_empty = 0`), so only empty fetches in a row count toward `EMPTY_APPLY_AFTER`. Add a
  bullet: a property timezone change clears `etag` and `content_hash` of its units' feeds (database
  trigger), so the next sync re-parses with the new timezone instead of returning `unchanged`.
- **Fetch safety**, SSRF bullet: add that 6to4 (`2002::/16`), Teredo (`2001::/32`) and local-use NAT64
  (`64:ff9b:1::/48`) are refused as whole ranges, because they tunnel or translate to IPv4 addresses
  the IPv4 list may refuse.
- **Parsing rules**:
  - Add a bullet: an impossible date or time (for example month 13 or day 45) is counted `invalid`
    and skipped; the check runs on the raw value because ical.js silently rolls it over (LANDMINE).
  - Replace the end handling: `DATE` ends are unchanged (`[DTSTART, DTEND)`, checkout day free). A
    date-time end later than the unit's local midnight rounds up to the next day, so the day it ends
    on stays busy: `[10th 15:00, 12th 18:00)` blocks the 10th to the 12th (exclusive end the 13th).
    An end exactly at local midnight is not rounded.
- **Testing**: add the new unit coverage: `parse-feed.unit.test.ts` (impossible dates, end rounding),
  `ical-feed-sync.unit.test.ts` (the stale result, `runFeedSyncFailure`, the fence version passed to
  `syncBlockedDates`), `address-guard.unit.test.ts` (6to4, Teredo, local-use NAT64). Note that the
  singleton setting is configuration, not unit-tested; the pgTAP fence test covers the outcome it
  protects (see `supabase/app_docs/ical-import-schema.md`).

### Step 2: Update `supabase/app_docs/ical-import-schema.md`

Source of truth: `supabase/migrations/20261216210633_ical_sync_follow_ups.sql`.

- **`ical_feed` columns table**: add a `sync_version` row: the fencing token of `sync_blocked_dates`,
  `bigint >= 0`, default 0, incremented by every apply. Reformat the table width if prettier needs
  it.
- **Functions table**: change the row to
  `sync_blocked_dates(feed_id, events, etag, content_hash, expected_version)` (the 4-argument
  version is dropped).
- **`sync_blocked_dates` bullet**: it now returns `(status, upserted, deleted)`. It locks the feed
  `FOR UPDATE` (re-reading the latest committed row); when `sync_version` differs from
  `expected_version` it returns `status = 'stale'` with `0, 0` and writes nothing. Otherwise it
  applies as before, increments `sync_version` and returns `status = 'applied'` (use the exact status
  string from the migration). A concurrent apply that committed first therefore makes the later one
  stale.
- **`mark_ical_unchanged` bullet**: it now resets `consecutive_empty` to 0 (an unchanged fetch breaks
  a run of empty fetches); still keeps the blocked dates, `etag` and `content_hash`.
- Add a short section (for example `## Timezone change`) after Functions: the
  `property_timezone_resets_ical_cache` trigger (`after update of timezone on public.property`, only
  when the value changes) runs `private.reset_ical_feed_cache()` (security definer,
  `search_path = ''`, no grant), which clears `etag` and `content_hash` of every feed of that
  property's units, only that property, so the next sync re-parses with the new timezone. Blocked
  dates are not touched until that sync.
- **Tests**: extend `sync_blocked_dates.test.sql` with the fence (two applies from the same version,
  the second is `stale` and the first one's rows stay); extend `ical_sync_jobs.test.sql` with
  unchanged resetting `consecutive_empty`; add `ical_timezone_change.test.sql`: a property timezone
  change clears the feeds' `etag` and `content_hash`, only for that property.

### Step 3: Update `docs/conditional-docs.md`

- In the `supabase/app_docs/ical-import-schema.md` entry, append to the existing second condition line
  (the one listing `request_ical_sync`, ... `host_ical_feed_failing` outbox kind) the text
  `, private.reset_ical_feed_cache or the property_timezone_resets_ical_cache trigger`, keeping the
  `or` phrasing grammatical (move the final `or` accordingly). Do not add a new entry or a new
  condition line.

### Step 4: Format and check

- Run `yarn prettier --write` on the three files if `--check` reports them, then
  `grep -n "$(printf '\342\200\224')" <the three files>` must print nothing (no em-dashes, U+2014).

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - the three markdown files are formatted.
- `grep -c "$(printf '\342\200\224')" apps/guest-communication-agent/app_docs/ical-import-sync.md supabase/app_docs/ical-import-schema.md docs/conditional-docs.md` - every count is 0.
- `grep -nE "sync_version|stale|singleton|onFailure|6to4|Teredo|rounds up" apps/guest-communication-agent/app_docs/ical-import-sync.md` and `grep -nE "sync_version|expected_version|stale|consecutive_empty|reset_ical_feed_cache|property_timezone_resets_ical_cache|ical_timezone_change" supabase/app_docs/ical-import-schema.md` and `grep -n "reset_ical_feed_cache" docs/conditional-docs.md` - each term is found.
- `yarn knip` - unchanged (docs only), still passes.
- `git diff origin/develop --stat` - lists the three documentation files.

## Patch Scope

**Lines of code to change:** about 50 to 70 lines of markdown across three files; no code.
**Risk level:** low
**Testing required:** prettier check and grep checks only; no code, SQL or tests change, so the unit,
build and pgTAP results from the main implementation stand.
