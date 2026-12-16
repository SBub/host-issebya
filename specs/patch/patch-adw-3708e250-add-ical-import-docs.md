# Patch: Add the iCal import feature docs, index entries and design doc updates

## Metadata

adw_id: `3708e250`
review_change_request: `Issue #1: Spec step 17 (Documentation) and the acceptance criterion 'App docs, conditional-docs entries and the design doc (export in M4.1) are updated' are not in the diff. Write the three app docs, add one conditional-docs entry per section (supabase, apps/web, apps/guest-communication-agent), and update docs/design/multi-tenant.md (D2 ical_feed row, D7 export in M4.1, M3 and M4 build plan rows). No em-dashes, then yarn prettier --write . Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-94-adw-3708e250-sdlc_planner-ical-calendar-import-sync.md`
**Issue:** Step 17 (Documentation) was never done. `supabase/app_docs/ical-import-schema.md`,
`apps/guest-communication-agent/app_docs/ical-import-sync.md` and `apps/web/app_docs/unit-calendars.md`
do not exist. `docs/conditional-docs.md` has no entries for them. `docs/design/multi-tenant.md` still
describes `ical_feed` with `source` (airbnb, booking, vrbo) and no sync columns. D7 does not say
export moves to M4.1. The M3 build plan row still says "sync and export (D7)".
**Solution:** Write the three docs from the code already on this branch, add three index entries
and make the four design doc edits. The change is documentation only, with no code changes.

## Files to Modify

- `supabase/app_docs/ical-import-schema.md` (new)
- `apps/guest-communication-agent/app_docs/ical-import-sync.md` (new)
- `apps/web/app_docs/unit-calendars.md` (new)
- `docs/conditional-docs.md`
- `docs/design/multi-tenant.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Write `supabase/app_docs/ical-import-schema.md`

- Source of truth: `supabase/migrations/20261216194421_ical_import_sync.sql` and the pgTAP files
  `supabase/tests/ical_feed.test.sql`, `blocked_date.test.sql`, `sync_blocked_dates.test.sql`,
  `ical_sync_jobs.test.sql`. Follow the style of `supabase/app_docs/tenant-core-schema.md`.
- Cover:
  - The tables `ical_feed` and `blocked_date`: columns (including `source` with `other`, `etag`,
    `content_hash`, `next_sync_at`, `last_success_at`, `consecutive_failures`,
    `consecutive_empty`), the constraints, and what each UNIQUE prevents (for example
    UNIQUE (`ical_feed_id`, `ical_uid`)).
  - RLS and column privileges: members cannot write `blocked_date` or the sync columns.
  - Every function with its caller and grant: `private.ical_sync_slot`, `request_ical_sync`,
    `claim_due_ical_feeds`, `sync_blocked_dates`, `mark_ical_unchanged`, `record_ical_empty_hold`,
    `record_ical_fetch_failure`, `outbox_ical_feed_failing_email`.
  - The slot format, and why Sync now and the scheduler share event ids.
  - The outbox kind and dedupe key of the failing-feed email.
  - How to run the tests (`yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`).

### Step 2: Write `apps/guest-communication-agent/app_docs/ical-import-sync.md`

- Source of truth: `apps/guest-communication-agent/src/ical/*.ts` (`ical-scheduler.ts`,
  `ical-feed-sync.ts`, `fetch-feed.ts`, `address-guard.ts`, `parse-feed.ts`, `sync-decision.ts`,
  `feed-url.ts`, `events.ts`, `ical-db.ts`), `src/outbox/emails.ts`, and the registration in
  `src/app/api/inngest/route.ts`.
- Cover:
  - How sync works: the scheduler cron, the lease and claim, the per-feed function and its
    concurrency limits.
  - Safety rules: never wipe on a bad fetch. A suspicious empty feed is applied only after 3
    empty fetches in a row. Backoff is 15 min, 30 min, 1 h, up to 6 h. The failing-feed email
    goes out after 24 h of failures, at most once per day.
  - Fetch safety: https only, an SSRF guard checked at connect time, redirect, size and time
    limits, and the dev localhost exception.
  - Feed URL privacy in logs (`feed-url.ts`).
  - Parsing rules: all-day ranges, date-time ranges, a missing DTEND, RRULE handling, and events
    with no UID.
  - How to test with the fixtures: link the fixture URL served by `apps/web/src/app/dev/ical/[file]`,
    press Sync now, then edit the files in `apps/web/dev-fixtures/ical/`.

### Step 3: Write `apps/web/app_docs/unit-calendars.md`

- Source of truth: `apps/web/src/app/dashboard/units/[unitId]/calendars/` (`actions.ts`,
  `calendars-section.tsx`, `ical-feed-form.tsx`), `src/app/dashboard/units/[unitId]/page.tsx`,
  `src/lib/ical-feeds.ts`, `src/lib/ical-events.ts`, `src/lib/ical-sources.ts`, `src/lib/db-errors.ts`,
  `src/app/dev/ical/[file]/route.ts` and `dev-fixtures/ical/README.md`.
- Cover:
  - The Calendars section on the unit page.
  - The add, remove and Sync now actions. `tenant_id` comes from the unit and never from the form.
  - The duplicate message, which comes from the UNIQUE violation, not from a pre-check.
  - The Sync now event id dedupe it shares with the scheduler, and that a failed send is swallowed.
  - The development-only fixture route and its path traversal guard.

### Step 4: Add the index entries to `docs/conditional-docs.md`

- Use the existing format (`- path`, `  - Conditions:`, `    - When ...`).
- Append `supabase/app_docs/ical-import-schema.md` at the end of the `## supabase` section, right
  before `## apps/web`. Conditions: changing `ical_feed` or `blocked_date`, or their RLS or
  privileges; changing any iCal sync function or the failing-feed outbox kind; and, optionally,
  adding a pgTAP test for them.
- Append `apps/web/app_docs/unit-calendars.md` at the end of the `## apps/web` section, right before
  `## apps/guest-communication-agent`. Conditions: changing the unit page Calendars section or its
  actions; changing Sync now or the duplicate feed message; and, optionally, using the dev iCal
  fixture route.
- Append `apps/guest-communication-agent/app_docs/ical-import-sync.md` at the end of the
  `## apps/guest-communication-agent` section, right before the `---` that comes before
  `## packages/dev-stack`. Conditions: changing the iCal scheduler, the per-feed sync, the fetcher
  or the parser; changing backoff, the empty-feed hold or the failing-feed email; and, optionally,
  debugging a feed that does not sync.

### Step 5: Edit `docs/design/multi-tenant.md`, then format

- D2 table, `ical_feed` row (around line 254): make it read `id`, `tenant_id`, `property_unit_id`,
  `source` (airbnb, booking, vrbo, other), `url`, `etag`, `content_hash`, `next_sync_at`,
  `last_synced_at`, `last_success_at`, `last_error`, `consecutive_failures`, `consecutive_empty`.
- D7 (around line 530): add a sentence under the **Export** bullet: "Export is built in M4.1,
  together with `booking`. M3 builds import only."
- Build plan row M3 (around line 778): replace "`ical_feed`, `blocked_date`, sync and export (D7)"
  with "`ical_feed`, `blocked_date`, import sync (D7)".
- Build plan row M4 (around line 779): append "; iCal export `/ical/<ical_export_token>.ics` (M4.1, D7)".
- Run `yarn prettier --write .` so the realigned tables and the new docs are formatted. Use no
  em-dashes in any file.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn knip`
- `rg -n "\x{2014}" supabase/app_docs apps/web/app_docs apps/guest-communication-agent/app_docs docs specs || true` must print nothing.
- `ls supabase/app_docs/ical-import-schema.md apps/guest-communication-agent/app_docs/ical-import-sync.md apps/web/app_docs/unit-calendars.md` lists all three files.
- `rg -n "ical-import-schema|ical-import-sync|unit-calendars" docs/conditional-docs.md && rg -n "import sync \(D7\)|M4.1" docs/design/multi-tenant.md` shows the new entries and edits.

## Patch Scope

**Lines of code to change:** about 250 lines of Markdown (three new docs, three index entries,
four design doc edits), and no code.
**Risk level:** low
**Testing required:** a formatting check, knip, the em-dash grep and presence checks. No code
changed, so typecheck, unit tests and pgTAP are unaffected.
