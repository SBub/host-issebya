# Chore: Finish the documentation of the availability and quote feature (#95)

## Metadata

issue_number: `112`
adw_id: `852fa9f3`
issue_json: `{"number":112,"title":"tech debt: Spec step 11 (Documentation) is not in the diff. The branch does not contain supabase/app_docs/avail","body":"Raised by the ADW review of https://github.com/SBub/host-issebya/pull/111 (run 85b387e2), which merged with this finding recorded as tech_debt rather than blocker. Finding: Spec step 11 (Documentation) is not in the diff. ... Suggested resolution: After the document phase has run, check which of these exist and add the missing ones. (1) Update apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md: case count, the availability category, the tools_called/tools_not_called checks, and FixtureUnit.calendar. (2) Add one line to supabase/app_docs/ical-import-schema.md saying blocked_date is read by private.unit_busy_ranges_raw (check_availability, unit_busy_ranges, public_busy_days). (3) Make sure the database functions (access rule, error codes, '[)' ranges, M4/M3.3 extension points) and the web /stay busy calendar are each described in the feature doc and indexed under the matching workspace section of docs/conditional-docs.md, with two or three 'when to read' conditions. Keep to the profile's one-doc-per-feature rule: extend the single feature doc rather than adding parallel ones. Original issue: #95. Branch: feat/issue-95-adw-85b387e2-availability-quote-agent-tools"}`

## Chore Description

Issue #95 (M3.2 availability and quote) merged without its spec step 11 (documentation). The
document phase has since run and later issues (#96 seasonal prices, #114 availability follow-ups)
extended its output, so the current state on `develop` is:

Already present (do not duplicate):

- The single feature doc `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`.
  It already describes the database functions (`check_availability`, `quote_stay`,
  `unit_busy_ranges`, `public_busy_days`, `public_calendar_synced_at`, `private.unit_busy_runs`,
  `private.unit_busy_ranges_raw`), the access rule (tenant member, or agent token whose
  conversation is on that unit; a tenant token has no access; `42501` otherwise), the error codes,
  the `'[)'` ranges, the M4 extension point (`booking` rows with the
  `start_date < p_to and end_date > p_from` predicate), seasonal prices (M3.3, issue #96, now
  inside `quote_stay`) and the web `/stay/[unitId]` busy calendar.
- Its index entry in `docs/conditional-docs.md`, but only under the
  `apps/guest-communication-agent` section.

Missing (this chore):

1. `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` still says "44 cases in
   nine categories". The suite now has 56 cases in ten categories (`availability` added, 12 cases
   in `evals/tenant-agent/cases/availability.ts`), two new checks `tools_called` and
   `tools_not_called` (`CaseExpectation.toolsCalled` / `toolsNotCalled`, scored in `scoring.ts`),
   the optional `FixtureUnit.calendar` (`blocked` `[start, end)` ranges, `feedCount`, `syncedAt`;
   absent means no feeds) and `FixtureUnit.pricePeriods` (seasonal prices), the fixture store's
   `checkAvailability` / `quoteStay` mirror of the SQL rules, and a new `validateCases` rule (an
   `availability` case expecting `check_availability` on a unit without a `calendar` is rejected).
   None of this is in the doc.
2. `supabase/app_docs/ical-import-schema.md` does not say who reads `blocked_date`.
3. The feature doc is not indexed under the `supabase` and `apps/web` sections of
   `docs/conditional-docs.md`, so an agent working on the SQL functions or the stay page calendar
   from those sections does not find it. Per the profile's one-doc-per-feature rule, the fix is
   index entries pointing at the existing single doc, not new parallel docs
   (`supabase/app_docs/availability-quote.md` and `apps/web/app_docs/stay-busy-calendar.md` from
   the original spec must NOT be created).

Documentation only; no code, migration or test changes.

## Relevant Files

Use these files to resolve the chore:

- `.adw/project.md` - Documentation section: one doc per feature, index rules, commit scope rules, no em-dashes.
- `AGENTS.md` - doc convention; `docs/conditional-docs.md` must list every doc.
- `docs/conditional-docs.md` - the index; gets two new entries (supabase and apps/web sections).
- `apps/guest-communication-agent/AGENTS.md` - workspace rules (read before editing its docs).
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - the single
  feature doc; verify it covers every point of item (3) of the issue and add this spec to its
  Specifications list.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` - stale case count,
  categories, checks and fixture shape; main edit of this chore.
- `apps/guest-communication-agent/evals/tenant-agent/types.ts` - source of truth for
  `CATEGORIES`, `CHECK_NAMES`, `FixtureUnit.calendar`, `FixtureUnit.pricePeriods`,
  `CaseExpectation.toolsCalled` / `toolsNotCalled`.
- `apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts` - the 12
  `availability` cases (ids to cite).
- `apps/guest-communication-agent/evals/tenant-agent/cases/*.ts` - count the case ids to confirm
  the total (44 + 12 = 56).
- `apps/guest-communication-agent/evals/tenant-agent/scoring.ts` - how `tools_called` (every listed
  tool called at least once) and `tools_not_called` (none of the listed tools called) are scored.
- `apps/guest-communication-agent/evals/tenant-agent/runner.ts` - `validateCases`, including the
  calendar rule.
- `apps/guest-communication-agent/evals/tenant-agent/fixture-store.ts` - in-memory mirror of
  `check_availability` and `quote_stay` (busy runs, staleness inputs, period pricing).
- `apps/guest-communication-agent/evals/tenant-agent/fixtures/one-room.ts`,
  `fixtures/apartment-three-units.ts` - the fixtures that carry a `calendar`.
- `apps/guest-communication-agent/evals/baseline.json` - has no `availability` row yet (mention it).
- `supabase/app_docs/ical-import-schema.md` - gets the one-line pointer to the readers of `blocked_date`.
- `supabase/app_docs/seasonal-prices.md` - context for M3.3 (`price_period`, `quote_stay`); read only.
- `specs/issue-95-adw-85b387e2-sdlc_planner-availability-quote-agent-tools.md` - original step 11
  and Phase 3 (eval cases), for what the docs were meant to say.
- `specs/issue-114-adw-3f36dcfc-sdlc_planner-availability-quote-follow-ups.md`,
  `specs/issue-96-adw-9023b4ad-sdlc_planner-seasonal-prices.md` - later changes the docs must reflect.
- `docs/design/multi-tenant.md` - D5/D7 wording for availability, if a term needs checking.

### New Files

None. (Deliberately: the one-doc-per-feature rule forbids `supabase/app_docs/availability-quote.md`
and `apps/web/app_docs/stay-busy-calendar.md`.)

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Confirm the current facts from the code

- Count the `id: "` entries in every `apps/guest-communication-agent/evals/tenant-agent/cases/*.ts`
  file (expected: golden 8, must_search 6, must_escalate 7, isolation 3, retrieval_filter 6,
  ambiguity 4, injection 7, host_answer 3, availability 12; total 56). Use the real numbers if they
  differ.
- Read `CATEGORIES` and `CHECK_NAMES` in `types.ts` (expected 10 categories; checks `completed`,
  `searched`, `escalation`, `search_query`, `escalate_question`, `tools_called`,
  `tools_not_called`, `must_include`, `must_include_any`, `must_not_include`, `canaries`,
  `grounded`).
- Confirm in `supabase/migrations/20261216203321_availability_quote.sql` and
  `20261216225247_availability_quote_follow_ups.sql` which functions call
  `private.unit_busy_ranges_raw` (expected: `unit_busy_ranges`, `check_availability` via
  `private.unit_busy_runs`, `public_busy_days`, and the availability gate before `quote_stay` in the
  agent). Cite only what the SQL shows.

### 2. Update `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`

- Add `specs/issue-95-adw-85b387e2-sdlc_planner-availability-quote-agent-tools.md`,
  `specs/issue-96-adw-9023b4ad-sdlc_planner-seasonal-prices.md` and this spec
  (`specs/issue-112-adw-852fa9f3-sdlc_planner-availability-quote-docs-follow-up.md`) to the
  Specification list, same link style as the existing lines.
- Overview: replace "44 cases in nine categories (...)" with the confirmed count and ten
  categories, `availability` appended to the list. Mention that the fixture store also serves
  `check_availability` and `get_quote` (no database).
- How it works: one bullet saying `fixture-store.ts` mirrors the SQL rules of
  `check_availability` (merged `[start, end)` busy runs, unclipped, adjacent runs chained, feed
  count and last sync for the staleness rule) and `quote_stay` (nightly price from the
  `pricePeriods` entry containing the night, else the base price; guests and date errors), and
  that a change to those SQL functions must be mirrored there.
- Adding a fixture and a case:
  - Fixture: `FixtureUnit` may carry `calendar` (`blocked: {start, end}[]` with exclusive `end`,
    `feedCount`, `syncedAt` or null; absent = the unit has no feeds) and `pricePeriods`
    (`name`, `start`, `end` exclusive, `nightlyPriceCents`). Name the fixtures that use them
    (`one-room`, `apartment-three-units`).
  - `expect`: add `toolsCalled` (each listed tool called at least once) and `toolsNotCalled` (none
    of them called) to the list of optional fields; note the `availability` cases use them with
    `check_availability`, `get_quote` and `escalate_to_host`.
  - `validateCases`: add the rule that an `availability` case expecting `check_availability` on a
    unit without a `calendar` is rejected.
  - Mention `EVAL_NOW` (2026-12-16) matters for availability cases (dates must be in the future and
    within the booking window; a date without a year resolves to its next occurrence).
- Reading the report: add `tools_called` and `tools_not_called` to the checks list, in
  `CHECK_NAMES` order.
- Add a short sentence (Notes or Updating the baseline) that `evals/baseline.json` has no
  `availability` row until the owner runs a full `--update-baseline`, and `--check` skips rows
  missing on one side. Do not edit `baseline.json` and do not change the Cost section's recorded
  numbers (they describe the run that wrote the baseline).
- Keep the existing style: short sentences, backticked identifiers, no em-dashes.

### 3. Add the `blocked_date` reader line to `supabase/app_docs/ical-import-schema.md`

- In the `### blocked_date` section (or right after "`blocked_date` is written only by
  `sync_blocked_dates`." in the RLS notes), add one line: `blocked_date` is read by
  `private.unit_busy_ranges_raw` (behind `check_availability`, `unit_busy_ranges` and
  `public_busy_days`), see `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`.
  Use the function list confirmed in step 1.

### 4. Check and finish the single feature doc

- In `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`, verify each item
  of issue point (3) is present: access rule, error codes (including `42501`), `'[)'` ranges, the
  M4 extension point, M3.3 (seasonal prices, now done in `quote_stay`), and the web `/stay/[unitId]`
  busy calendar. Add only what is missing; do not restructure the doc.
- Add this spec to its **Specifications** list.
- Add one line to its Testing section's offline evals bullet pointing to
  `tenant-agent-offline-evals.md` for how the `availability` cases and the `tools_called` /
  `tools_not_called` checks work.

### 5. Index the feature doc under the `supabase` and `apps/web` sections

- In `docs/conditional-docs.md`, `## supabase` section, append at the end of the section (after
  the `supabase/app_docs/seasonal-prices.md` entry) an entry for
  `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` with conditions, for example:
  - When changing `check_availability`, `quote_stay`, `unit_busy_ranges`, `public_busy_days`, `public_calendar_synced_at`, `private.unit_busy_runs` or `private.unit_busy_ranges_raw` (access rule, error codes, `'[)'` ranges)
  - When adding M4 `booking` rows to the busy ranges, or anything else that makes a date busy
  - When writing pgTAP tests for availability or quotes (`check_availability`, `quote_stay`, `availability_isolation`, `public_busy_days`)
- In the `## apps/web` section, append at the end (after `apps/web/app_docs/unit-calendars.md`) an
  entry for the same doc with conditions, for example:
  - When changing the busy calendar on `/stay/[unitId]` (`src/lib/busy-calendar.ts`, `busy-calendar.tsx`) or "Calendar last updated"
  - When changing the unconfirmed calendar notice (`isCalendarUnconfirmed`, `CALENDAR_UNCONFIRMED_TEXT`) or reading `get_public_unit.timezone` / `has_calendar_feeds`
- Optionally extend the `tenant-agent-offline-evals.md` entry in the agent section with one
  condition: "When adding an `availability` case or a fixture `calendar` / `pricePeriods`". Keep
  every entry to two or three conditions where new, and match the existing indentation and blank
  lines.

### 6. Format and validate

- `yarn prettier --write` on the four edited markdown files, then run the Validation Commands.
- `grep -nP "\x{2014}" <edited files>` must print nothing (no em-dashes).
- Commit with a scope-less Conventional Commit (multi-workspace docs change), for example
  `docs: document availability evals and index the availability doc (#112)`, no `Co-Authored-By`,
  "Generated with" or "Authored by" lines.

## Test Coverage

No test needed: the change is documentation only (four markdown files: two app_docs updates, one
supabase app_doc line and the index). No code, schema, eval case or behaviour changes, so there is
nothing a test could catch; `yarn prettier --check .` covers the markdown formatting.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn prettier --check .` - the edited markdown files are formatted (lefthook runs this on commit).
- `grep -nP "\x{2014}" docs/conditional-docs.md supabase/app_docs/ical-import-schema.md apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - must print nothing (profile: no em-dashes).
- `yarn knip` - dead-code check stays green (lefthook runs it on commit).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - no regression in the workspaces whose docs changed.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - no regression.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - includes the offline eval smoke test (`validateCases`), which the doc now describes; lefthook runs tests on push.
- `yarn turbo run build` - unfiltered, as the profile prescribes for a change touching `supabase/` and repo-root docs.
- `yarn supabase start` then `yarn supabase db reset` then `yarn supabase test db` - the profile requires the database checks whenever `supabase/` changed (here only `supabase/app_docs/`), and always since `supabase/tests/` exists; local Docker database only.

## Notes

- Do not create `supabase/app_docs/availability-quote.md` or `apps/web/app_docs/stay-busy-calendar.md`:
  the issue explicitly asks to keep one doc per feature and index it from each workspace section.
  The cross-workspace entry pattern already exists (`apps/web/app_docs/login.md` is indexed under
  `## supabase`).
- The doc lives under `apps/guest-communication-agent/app_docs/` because most of #95 is there; that
  stays.
- "M3.3 extension point" in the issue is now history: seasonal prices shipped in #96 inside
  `quote_stay`. Describe it as done (the feature doc already does), not as a future hook.
- Do not touch `evals/baseline.json`, any migration, or any eval case. Do not run the paid
  `yarn workspace guest-communication-agent eval`.
- Never run a dev server (profile Protected).
