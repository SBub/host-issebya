# Patch: document the degraded iCal feed health state (spec Step 9)

## Metadata

adw_id: `71292d50`
review_change_request: `Issue #1: Spec Step 9 (Documentation) is not in the diff. No docs file is touched; after merge the docs would still say sync_blocked_dates is a plain success, list check_availability without calendar_degraded, say the failing email is only for 24 hours without success, and leave the outbox recovered-skip rule (now also requires degraded_since to be null) undocumented. Do Step 9 as the spec words it, then run the em-dash grep. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-155-adw-71292d50-sdlc_planner-ical-feed-degraded-health-state.md`
**Issue:** The implementation (migration `supabase/migrations/20261217194309_ical_feed_degraded.sql`,
agent, outbox, web) landed without spec Step 9. Six documents still describe the old behaviour:
no `degraded_since` column, `sync_blocked_dates` as a plain success, `check_availability` without
`calendar_degraded`, the failing-feed email only for 24 hours without success, and an outbox that
skips any feed with `consecutive_failures = 0` as `recovered` (no longer true: `process-outbox.ts`
now skips only when `degradedSince` is also null).
**Solution:** Docs-only change. Edit the six files exactly as spec Step 9 lists, describing what
the diff already implements (read the migration, `process-outbox.ts`, `emails.ts`,
`availability-tool.ts`, `busy-calendar.ts` and `calendars-section.tsx` for the exact wording). No
code, test or migration change. No new doc file. Then run the em-dash grep.

## Files to Modify

- `supabase/app_docs/ical-import-schema.md`
- `apps/guest-communication-agent/app_docs/ical-import-sync.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`
- `apps/web/app_docs/unit-calendars.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: `supabase/app_docs/ical-import-schema.md`

- Spec list (top, lines 7-12): append
  `specs/issue-155-adw-71292d50-sdlc_planner-ical-feed-degraded-health-state.md` and
  `specs/patch/patch-adw-71292d50-document-ical-feed-degraded.md`.
- Migrations paragraph (Overview, around line 21-24): append
  `supabase/migrations/20261217194309_ical_feed_degraded.sql` (issue #155).
- `### ical_feed` column table: add a `degraded_since` row (timestamptz, null): since when the feed
  applies with unreadable events (kept UIDs or events without a readable UID); null after a fully
  readable apply; written only by `sync_blocked_dates`; members read it, never write it. Keep the
  table aligned for prettier.
- After the table, add a short "Health states" paragraph: ok (`degraded_since` null, no failures),
  degraded (`degraded_since` set: the apply succeeded but some events could not be read, so busy
  days are not confirmed), failed (`consecutive_failures > 0`).
- Functions table: add rows for `private.unit_calendar_degraded(unit_id)` (internal, no access
  check, revoked from `public`, `anon`, `authenticated`) and `public_calendar_degraded(unit_id)`
  (the guest page, anyone, one boolean). Note `check_availability` now also returns
  `calendar_degraded`.
- `sync_blocked_dates` bullet (around lines 150-170): when `keep_uids` is not empty or
  `unreadable_events > 0` it sets `degraded_since` to `coalesce(degraded_since, now())` (the first
  time is kept); a fully readable apply sets it to null; both only under the `sync_version =
expected_version` fence (a stale apply leaves it untouched). When the feed has been degraded for
  24 hours it queues `host_ical_feed_failing` in the same transaction (same dedupe key, at most once
  per feed and UTC day). `mark_ical_unchanged`, `record_ical_empty_hold` and
  `record_ical_fetch_failure` do not change it.
- `record_ical_fetch_failure` bullet: it also queues the email when the feed has been degraded for
  24 hours (`degraded_since <= now() - 24 hours`), not only after 24 hours without success.
- `outbox_ical_feed_failing_email` bullet: also returns `degraded_since`.
- `## Failing-feed email`: one sentence that the email is queued for 24 hours without success or 24
  hours degraded.
- `## Tests`: add `ical_feed_degraded.test.sql` (set and first time kept, cleared on a readable
  apply, untouched by a stale apply and by the other health writes, the 24-hour email from an apply
  and from a failure, `check_availability.calendar_degraded`, `public_calendar_degraded`) and the
  `check_availability.test.sql` update.

### Step 2: `apps/guest-communication-agent/app_docs/ical-import-sync.md`

- Spec list: append the issue #155 spec.
- Safety rules (around lines 96-105): after the unreadable-events and kept-UID sentences, add that
  such an apply now marks the feed degraded (`degraded_since`): the agent treats the unit's
  calendar as stale and hands over to the host (`calendar_degraded`), the guest page shows the
  unconfirmed notice, and the host page says guests are told the host will confirm dates.
- Failing-feed email bullet (lines 114-117): queued by `record_ical_fetch_failure` after 24 hours
  without success, and by `sync_blocked_dates` or `record_ical_fetch_failure` when the feed has been
  degraded for 24 hours; the outbox renders the degraded wording when `consecutiveFailures` is 0 and
  `degradedSince` is set (see `outbox-email-notifications.md`).
- `## Testing`: add an issue #155 bullet: `tests/ical/ical-degraded-email.integration.test.ts`
  (local stack: a feed degraded for 24 hours queues one failing-feed email per UTC day carrying
  `degraded_since`; a freshly degraded feed queues none).

### Step 3: `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`

- Spec list: append the issue #155 spec.
- `check_availability` line (line 21): result is
  `{available, overlapping, calendar_synced_at, feed_count, calendar_degraded}`;
  `calendar_degraded` is true when any feed of the unit applied with unreadable events
  (`private.unit_calendar_degraded`, migration `20261217194309_ical_feed_degraded.sql`).
- Line 24: add `public.public_calendar_degraded(unit_id)` (anonymous, one boolean).
- `availability-tool.ts` line (41): `isCalendarStale` is also true when `calendar_degraded` is
  true (even if synced recently), so the agent escalates and gives no availability or quote.
- Web side paragraph (75): `isCalendarUnconfirmed` also shows the notice when
  `public_calendar_degraded` is true.
- `## Testing`: mention the degraded cases in `availability-tool.unit.test.ts`,
  `quote-tool.unit.test.ts`, `busy-calendar.unit.test.ts`, `stay/[unitId]/page.unit.test.ts` and
  `ical_feed_degraded.test.sql`.

### Step 4: `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` and `apps/web/app_docs/unit-calendars.md`

- Outbox doc: add the issue #155 spec to its list. In `## Kinds` add a `host_ical_feed_failing`
  row (cause `record_ical_fetch_failure` or `sync_blocked_dates`, dedupe
  `ical-failing-<feed_id>-<UTC date>`, payload `{ical_feed_id}`, now) and a short paragraph: context
  reader `outbox_ical_feed_failing_email` (now with `degraded_since`, read as `degradedSince`);
  when `consecutiveFailures` is 0 and `degradedSince` is set the email uses the degraded subject
  `Some events in a calendar for <unit> could not be read for 24 hours` and the intro `Some events
in the <label> calendar<host> linked to <unit> could not be read since <since> UTC. Guests are told
the host will confirm dates until this is fixed.`, otherwise the failing wording; copy the exact
  strings from `src/outbox/emails.ts`. In `## Skipped reasons` add `feed_gone` and `recovered`
  (the feed has `consecutive_failures = 0` and `degraded_since` null).
- `unit-calendars.md`: add the issue #155 spec to its list; in `## Calendars section`, after the
  "last error" item, say that when `degraded_since` is set (now selected by `loadIcalFeeds`) the
  feed also shows "Guests are told the host will confirm dates until this is fixed."; in
  `## Tests` mention the `page.unit.test.ts` case.

### Step 5: `docs/conditional-docs.md` and the em-dash check

- `supabase/app_docs/ical-import-schema.md` entry: add `degraded_since`, `public_calendar_degraded`
  and `private.unit_calendar_degraded` to its second condition.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` entry (around line
  94, the one listing `public_calendar_synced_at`): add `calendar_degraded`,
  `public_calendar_degraded` and `private.unit_calendar_degraded`.
- Run `yarn prettier --write` on the six files, then the em-dash grep below (must print nothing).

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -c degraded supabase/app_docs/ical-import-schema.md apps/guest-communication-agent/app_docs/ical-import-sync.md apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md apps/guest-communication-agent/app_docs/outbox-email-notifications.md apps/web/app_docs/unit-calendars.md docs/conditional-docs.md` - every count is above 0.
- `yarn prettier --check .` - format, including the docs and this patch plan.
- `yarn knip` - unchanged (docs only).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unchanged, still passes (docs only; confirms nothing else moved).
- `grep -rnP "\x{2014}" specs/issue-155-adw-71292d50-sdlc_planner-ical-feed-degraded-health-state.md specs/patch/patch-adw-71292d50-document-ical-feed-degraded.md supabase apps/web/src apps/web/app_docs apps/guest-communication-agent/src apps/guest-communication-agent/tests apps/guest-communication-agent/app_docs docs` - must print nothing (no em-dashes).

## Patch Scope

**Lines of code to change:** about 60 to 90 lines of Markdown across six docs, no code.
**Risk level:** low
**Testing required:** prettier check, the em-dash grep and the `degraded` grep; the unit tests only
confirm no regression since no code changes.
