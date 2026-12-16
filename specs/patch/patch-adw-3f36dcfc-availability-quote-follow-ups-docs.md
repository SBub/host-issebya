# Patch: Document the availability and quote follow-ups (spec step 9)

## Metadata

adw_id: `3f36dcfc`
review_change_request: `Issue #1: Spec step 9 (Documentation) is not in the diff. apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md was not updated (line 56 still says the stay page computes "today" in UTC), apps/web/app_docs/login.md and apps/web/app_docs/host-content-edits.md do not list the new get_public_unit columns timezone / has_calendar_feeds or migration 20261216225247_availability_quote_follow_ups.sql, and docs/conditional-docs.md lacks the new condition on the tenant-agent-availability-quote.md entry. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-114-adw-3f36dcfc-sdlc_planner-availability-quote-follow-ups.md`
**Issue:** Step 9 (Documentation) of the spec was never done: `git diff origin/develop --stat -- docs apps/*/app_docs supabase/app_docs` is empty. The feature doc still describes the old behaviour (UTC "today" on the stay page, clipped `overlapping`, no availability gate in `get_quote`, old How to Use step 3), the web docs miss the two new `get_public_unit` columns and the new migration, and the conditional-docs index misses the new condition.
**Solution:** Documentation-only edits to four files, exactly as spec step 9 lists. No code, SQL or test changes. No em-dashes.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
- `apps/web/app_docs/login.md`
- `apps/web/app_docs/host-content-edits.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`

- **Specifications:** add `- specs/issue-114-adw-3f36dcfc-sdlc_planner-availability-quote-follow-ups.md` under the existing issue-95 entry.
- **How it works:** after the paragraph about `20261216203321_availability_quote.sql`, add a paragraph for `supabase/migrations/20261216225247_availability_quote_follow_ups.sql` (issue #114):
  - `check_availability.overlapping` is now the unclipped merged busy run that touches the stay, from `private.unit_busy_runs(unit_id, from, to)`: its `end_date` is the first free day (check-out day of the run), even past the stay's check-out, and adjacent runs are chained. `private.unit_busy_runs` is revoked from `public`, `anon` and `authenticated`.
  - `private.unit_busy_ranges_raw` filters on the plain columns with `start_date < p_to and end_date > p_from` (the same as the `'[)'` daterange overlap), so `blocked_date_unit_start_idx` serves it. M4's `booking` table must use the same predicate when it is added to the raw ranges.
  - `get_public_unit` gains `timezone` (the property's IANA zone) and `has_calendar_feeds` (one boolean, never a feed URL or id).
- Agent side bullets:
  - `quote-tool.ts`: `get_quote` first runs the availability check and the staleness rule; for busy dates, a stale calendar, a never-synced feed or a stay error it returns no price and never calls `quoteStay` (the tool decides, not the prompt).
  - `prompt.ts`: replace the "ask when dates or guests are missing" wording with: `check_availability` is called as soon as both dates are known, without the number of guests; the number of guests is asked only before `get_quote`; a date without a year means its next occurrence on or after today in the date table.
- Web side: the stay page computes "today" and past days in the property zone (`get_public_unit.timezone`), and shows the unconfirmed calendar notice (`CALENDAR_UNCONFIRMED_TEXT`, `isCalendarUnconfirmed` in `apps/web/src/lib/busy-calendar.ts`, same 6 hour rule as the agent) when `has_calendar_feeds` is true and the calendar never synced or is stale.
- **How to Use** step 3: replace with "If dates are missing the agent asks for them; it asks for the number of guests only before a quote."
- **Notes:** delete the line "The stay page computes "today" in UTC because `get_public_unit` does not return the time zone, ...". Update the extension-points line so M4's `booking` rows go into `private.unit_busy_ranges_raw` with the `start_date < p_to and end_date > p_from` predicate.
- **Testing:** mention the new pgTAP assertions in `check_availability.test.sql` (unclipped run, adjacent chain) and `get_public_unit.test.sql` (`timezone`, `has_calendar_feeds` for anon), and the `quote-tool.unit.test.ts` gate cases.

### Step 2: Update `apps/web/app_docs/login.md`

- After the paragraph on `20261214094327_hosts_no_self_chat_drop_closed_status.sql` (in "Migration and its four functions", near line 151 where `chat_available` is described), add: `supabase/migrations/20261216225247_availability_quote_follow_ups.sql` (issue #114) recreates `get_public_unit` adding `timezone` (the property's IANA zone, used by `/stay/<unitId>` for "today") and `has_calendar_feeds` (whether the unit has any calendar feed, used for the unconfirmed calendar notice; never a feed URL or id).

### Step 3: Update `apps/web/app_docs/host-content-edits.md`

- In the Files list, after the `20261214124536_public_unit_fields.sql` bullet (line 39 to 42), add a bullet: `supabase/migrations/20261216225247_availability_quote_follow_ups.sql`: recreates `get_public_unit` again with two more columns, `timezone` and `has_calendar_feeds` (issue #114); still never returns the iCal token, hashes, embeddings or `tenant_id`.

### Step 4: Update `docs/conditional-docs.md`

- In the `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` entry, append a fourth condition:
  `- When changing \`private.unit_busy_runs\`, \`get_public_unit.timezone\` / \`has_calendar_feeds\` or the stay page's unconfirmed calendar notice`

### Step 5: Check for em-dashes and formatting

- `grep -nP '\x{2014}' <the four files>` returns nothing (no em-dash character).
- `yarn prettier --write` on the four files if `--check` fails.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `git diff origin/develop --stat -- docs apps/*/app_docs supabase/app_docs` - lists the four files.
- `grep -n "UTC because" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - returns nothing.
- `grep -nP '\x{2014}' apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md apps/web/app_docs/login.md apps/web/app_docs/host-content-edits.md docs/conditional-docs.md` - returns nothing.
- `yarn prettier --check .` - formatting.
- `yarn knip` - unchanged (documentation only).

## Patch Scope

**Lines of code to change:** about 30 lines of Markdown, no code
**Risk level:** low
**Testing required:** formatting check and grep checks only; no code, SQL or tests change
