# Bug: M3.2 availability and quote follow-ups

## Metadata

issue_number: `114`
adw_id: `3f36dcfc`
issue_json: `{"number":114,"title":"M3.2 follow-ups: wrong 'free again from', quotes for busy dates, guest-count question, UTC today on the guest page, no stale warning, dates without a year, overlap index"}`

## Bug Description

Seven follow-ups from the review of PR #111 (M3.2 availability and quote, issue #95). The design
limits found in the same review (a fresh sync time is not a correct calendar, availability is not a
promise, M4's single lock across `blocked_date` and `booking`, "always call the tool" being only a
prompt rule) are out of scope.

1. **Wrong "free again from".** `public.check_availability` clips each merged busy range to the
   stay (`private.unit_busy_ranges_raw`, migration `20261216203321_availability_quote.sql` lines
   209-211) and `formatAvailability` (`apps/guest-communication-agent/src/tenant-agent/availability-tool.ts:80-82`)
   prints the clipped end as "free again from". Sea View busy 2027-01-04 to 2027-01-08 (check-out
   day free), guest asks 2027-01-05 to 2027-01-06: the tool says "free again from 2027-01-06"
   although the 6th and 7th are busy. Expected: "free again from 2027-01-08".
2. **`get_quote` prices busy or unconfirmed dates.** `quote_stay` never checks availability or
   calendar staleness, so the agent can reply "those dates are taken, but it would be 360 EUR".
   Expected: `get_quote` returns a "not available" result (no price) when the stay overlaps a busy
   range, and a "cannot confirm" result when the calendar is stale. The tool decides, not the
   prompt.
3. **Counter-question for guests.** `prompt.ts:73` tells the model to ask for dates and guests
   before calling any tool. "Is it free from 3 to 7 August?" gets "How many guests?". Expected:
   `check_availability` is called as soon as both dates are known; the guest count is asked only
   before `get_quote`.
4. **UTC "today" on the guest page.** `apps/web/src/app/stay/[unitId]/page.tsx:49` uses
   `todayUtc` (`apps/web/src/lib/busy-calendar.ts:87-90`) because `get_public_unit` does not return
   the property's time zone. In a far-east zone (for example `Pacific/Kiritimati`, UTC+14) the page
   starts the calendar one day early and marks today as not past. Expected: today in the property's
   zone.
5. **No warning for a stale or never-synced calendar.** `busy-calendar.tsx:20` hides "Calendar
   last updated" when `public_calendar_synced_at` is null, so a unit whose feed never succeeded
   looks fully free. Expected: "Calendar not confirmed, the host will confirm dates" when the unit
   has feeds and the sync time is null or older than 6 hours (the agent's `isCalendarStale` rule).
6. **Dates without a year.** Nothing tells the model that "3 to 7 August" means its next
   occurrence, so it may pass a past year and get `in_the_past`. Expected: one prompt rule.
7. **Overlap filter without a usable index (low priority).** `unit_busy_ranges_raw` filters with
   `daterange && daterange`, which the btree `blocked_date_unit_start_idx (property_unit_id,
start_date)` can use only for the unit prefix. Expected: `start_date < p_to and end_date >
p_from`, same semantics.

## Problem Statement

The availability tool reports a wrong first free day, the quote tool prices dates it should refuse,
the prompt blocks the availability tool behind a guest count and leaves yearless dates ambiguous,
and the public unit page computes "today" in UTC and shows an unconfirmed calendar as free. The
busy-range overlap predicate also cannot use the existing btree beyond the unit.

## Solution Statement

Surgical changes in three workspaces, keeping every public SQL signature (`quote_stay` in
particular, #96 builds on it):

- **supabase** (one new migration, `availability_quote_follow_ups`):
  - Add `private.unit_busy_runs(p_unit_id, p_from, p_to)`: `range_agg` over **all** of the unit's
    `blocked_date` rows (index prefix `property_unit_id`), then keep the merged ranges that
    overlap `[p_from, p_to)`, **unclipped**. Merging all of the unit's rows (not only the rows
    overlapping the window) makes a chain of adjacent blocks that continues past the stay one range,
    so the end is the real first free day.
  - `create or replace function public.check_availability` (same signature, same jsonb keys) so
    `overlapping` comes from `private.unit_busy_runs`; update its comment ("unclipped: the merged
    busy run, its end_date is the first free day").
  - `create or replace function private.unit_busy_ranges_raw` with the predicate
    `b.start_date < p_to and b.end_date > p_from` (item 7). Output unchanged (still clipped; it
    serves `unit_busy_ranges` and `public_busy_days`). Comment states the choice and that M4's
    `booking` table must use the same predicate with a `(property_unit_id, start_date)` btree.
  - `drop function public.get_public_unit(uuid)` and recreate it with the same columns plus
    `timezone text` (`p.timezone`) and `has_calendar_feeds boolean` (`exists` an `ical_feed` of the
    unit), appended at the end; re-issue `revoke all ... from public` and
    `grant execute ... to anon, authenticated` exactly as `20261214124536_public_unit_fields.sql`
    does, plus a `comment on function`. The return type changes, so `create or replace` is not
    possible.
- **apps/guest-communication-agent**:
  - `runGetQuote` (quote-tool.ts) takes `now: Date`, calls `deps.store.checkAvailability` first and
    returns, without calling `quoteStay`: the stay error text for a stay error, `STALE_CALENDAR_TEXT`
    when `isCalendarStale`, or a new `QUOTE_NOT_AVAILABLE_TEXT` ("Not available: these dates
    overlap busy nights, so no price can be given. Do not give a price. Tell the guest these dates
    are taken and suggest other dates.") when not available. Only then `quoteStay`. `guest-reply.ts`
    passes `now: deps.now()`.
  - `prompt.ts`: replace line 73 with two rules (call `check_availability` as soon as both dates
    are known, even without a guest count; ask for the number of guests only before `get_quote`;
    ask for missing dates and call no tool) and add the yearless-date rule ("A date without a year
    means its next occurrence on or after today in the date table.").
  - `evals/tenant-agent/fixture-store.ts`: `checkAvailability` mirrors the new unclipped
    `overlapping`.
  - Two eval cases in `evals/tenant-agent/cases/availability.ts`.
- **apps/web**:
  - `busy-calendar.ts`: replace `todayUtc` with `todayIn(timeZone, now)` (Intl `en-CA`, falls back to
    UTC for a zone the runtime's ICU rejects, like the agent's prompt) and add
    `isCalendarUnconfirmed({ hasFeeds, syncedAt, now })` (6 hours, same rule as `isCalendarStale`).
  - `page.tsx`: `PublicUnit` gains `timezone` and `has_calendar_feeds`; today is
    `todayIn(unit.timezone, now)`; pass `unconfirmed` to `BusyCalendar`.
  - `busy-calendar.tsx`: render `<p>Calendar not confirmed, the host will confirm dates</p>` when
    `unconfirmed`; keep "Calendar last updated" whenever `syncedAt` is set.

## Steps to Reproduce

1. `yarn supabase start && yarn supabase db reset`.
2. As a member of tenant A (see `supabase/tests/check_availability.test.sql`), insert a
   `blocked_date` on unit A from `today+10` to `today+14` and call
   `public.check_availability(unit A, today+11, today+12)`: `overlapping` is
   `[{start_date: today+11, end_date: today+12}]`, so the agent text says "free again from today+12"
   (item 1). Add a second block `today+14` to `today+16`: the true first free day is `today+16`.
3. `public.quote_stay(unit A, today+11, today+13, 2)` returns a full price for busy nights (item 2);
   the agent's `runGetQuote` passes it straight to `formatQuote`.
4. `buildSystemPrompt` contains "If the dates or the number of guests are missing, ask for them and
   call no tool" and no yearless-date rule (items 3, 6).
5. `select * from public.get_public_unit(<unit>)` has no time zone and no feed flag; with the system
   clock at `2026-12-16T12:00:00Z` and a property in `Pacific/Kiritimati` (already 2026-12-17
   there) the stay page asks `public_busy_days` from `2026-12-16` (item 4).
6. A unit with an `ical_feed` whose `last_success_at` is null renders no calendar notice at all
   (item 5).

## Root Cause Analysis

- Item 1: one private helper (`unit_busy_ranges_raw`) serves both the public calendar (where
  clipping to the window is correct) and `check_availability` (where the list is used to tell the
  guest when the unit is free again, so clipping is wrong). It also merges only rows overlapping the
  window, so an adjacent block beyond the stay would still cut the run short even unclipped.
- Item 2: `quote_stay` and `runGetQuote` only price; availability and staleness live only in the
  availability tool and the prompt asks the model to combine them.
- Items 3 and 6: prompt wording (line 73 couples dates and guests; no yearless-date rule).
- Items 4 and 5: `get_public_unit` exposes neither the property zone nor whether the unit has feeds,
  and `public_calendar_synced_at` returns null both for "no feeds" and "a feed never succeeded", so
  the page cannot apply the stale rule.
- Item 7: the range-overlap operator on expressions is not indexable by a btree on `start_date`.

## Relevant Files

Use these files to fix the bug:

- `docs/design/multi-tenant.md` - D5 and D7 (availability from two sources read together; quotes).
- `supabase/migrations/20261216203321_availability_quote.sql` - current `unit_busy_ranges_raw`,
  `check_availability`, `quote_stay`, `public_busy_days`, `public_calendar_synced_at`,
  `private.unit_calendar_sync`. Never edit it; the new migration replaces functions.
- `supabase/migrations/20261214124536_public_unit_fields.sql` - current `get_public_unit`
  (drop/recreate pattern, grants).
- `supabase/migrations/20261216194421_ical_import_sync.sql` - `blocked_date`, `ical_feed`,
  `blocked_date_unit_start_idx`.
- `supabase/tests/check_availability.test.sql` - its "clipped to the stay" assertion changes to
  unclipped; new assertions for item 1.
- `supabase/tests/get_public_unit.test.sql` - asserts the exact output columns and modes; extend
  with `timezone` and `has_calendar_feeds`.
- `supabase/tests/unit_busy_ranges.test.sql`, `supabase/tests/public_busy_days.test.sql` - must
  still pass unchanged (item 7 keeps semantics).
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants`, `tests.authenticate_as*`.
- `supabase/app_docs/ical-import-schema.md`, `supabase/app_docs/tenant-core-schema.md` - migration
  and test conventions.
- `apps/guest-communication-agent/AGENTS.md` - tool tiers (`steppedSpan`, one span for a read-only
  tool), comment rules.
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts` - `formatAvailability`,
  `isCalendarStale`, `STALE_CALENDAR_TEXT`, `stayErrorText`.
- `apps/guest-communication-agent/src/tenant-agent/quote-tool.ts` - `runGetQuote`, `formatQuote`.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - dispatch of `GET_QUOTE`
  (lines 189-197) must pass `now`.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` - `AvailabilityResult`,
  `checkAvailability` (shape unchanged; `DateRange.end` stays "the first free day").
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - lines 72-74.
- `apps/guest-communication-agent/tests/tenant-agent/quote-tool.unit.test.ts`,
  `availability-tool.unit.test.ts`, `prompt.unit.test.ts`, `guest-reply.unit.test.ts`,
  `fake-agent-db.ts` - tests to extend; fakes may need `checkAvailability`.
- `apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts`,
  `evals/tenant-agent/fixture-store.ts` - eval cases and the in-memory SQL mirror.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - feature doc to
  update.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` - how eval cases are added.
- `apps/web/AGENTS.md` - `@/` imports, `failOnDbError`, test naming.
- `apps/web/src/lib/busy-calendar.ts`, `apps/web/src/lib/busy-calendar.unit.test.ts` - `todayUtc`
  to replace, new helpers and tests.
- `apps/web/src/app/stay/[unitId]/page.tsx`, `page.unit.test.ts` - the page and its rendered-HTML
  tests (mocked `get_public_unit`).
- `apps/web/src/app/stay/[unitId]/busy-calendar.tsx` - the notice.
- `apps/web/src/app/chats/page.tsx` - also calls `get_public_unit`; reads a subset of columns, so
  two appended columns are harmless (no change).
- `apps/web/app_docs/login.md`, `apps/web/app_docs/host-content-edits.md` - document
  `get_public_unit` fields; add the two new columns.

### New Files

- `supabase/migrations/<timestamp>_availability_quote_follow_ups.sql` - created with
  `yarn supabase migration new availability_quote_follow_ups`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the pgTAP regression tests first (they fail before the fix)

- In `supabase/tests/check_availability.test.sql`:
  - Change the assertion "the overlapping range is listed, clipped to the stay" (stay
    `local_day(9)` to `local_day(12)`) to expect `{start_date: local_day(10), end_date: local_day(14)}`
    with the description "the overlapping range is the whole merged busy run, not clipped".
  - Add the issue's exact case: stay `local_day(11)` to `local_day(12)` (inside a busy range that
    continues past the stay) returns `overlapping = [{start_date: local_day(10), end_date:
local_day(14)}]`, so `end_date` is the first free day.
  - Add a chained case on a unit without other blocks (for example unit A3, which already exists
    in the file, or a second block on unit A): blocks `[20, 24)` and `[24, 27)` (adjacent), stay
    `[21, 22)` returns one range `[20, 27)`.
  - Bump `select plan(n)` accordingly. Update the header comment (no longer "clipped").
- In `supabase/tests/get_public_unit.test.sql`: append `'timezone', 'has_calendar_feeds'` to the
  expected `proargnames`, two more `'t'` in `proargmodes` (and its description: sixteen table
  columns), and add assertions as anon: `timezone` equals the seeded property's zone
  (`Europe/Lisbon`); `has_calendar_feeds` is true for the seeded unit A that has feed
  `...0009-00000000000a` and false for a unit without a feed (insert one as in
  `check_availability.test.sql`, or use an existing feedless unit). Bump `plan`.

### 2. Write the migration

- `yarn supabase migration new availability_quote_follow_ups`. Header comment: issue #114, the
  three changes, "every public signature stays".
- `create function private.unit_busy_runs(p_unit_id uuid, p_from date, p_to date) returns table
(start_date date, end_date date)`, `language sql stable security definer set search_path = ''`:
  `range_agg(daterange(b.start_date, b.end_date, '[)'))` over `public.blocked_date b where
b.property_unit_id = p_unit_id`, `unnest`, keep `r && daterange(p_from, p_to, '[)')`, return
  `lower(r), upper(r)` ordered. Comment: unclipped, end is the first free day; merges every row of
  the unit so an adjacent chain past the window is one run; M4 adds `booking` rows here as well.
  `revoke all ... from public, anon, authenticated`.
- `create or replace function public.check_availability(unit_id uuid, check_in date, check_out
date)`: copy the existing body, change only the source of `v_overlapping` to
  `private.unit_busy_runs`. Re-issue `comment on function` with "unclipped merged busy runs whose
  end_date is the first free day". Grants persist on `create or replace`; still re-state
  `revoke all ... from public, anon, authenticated` and `grant execute ... to authenticated` for
  clarity.
- `create or replace function private.unit_busy_ranges_raw(...)`: identical body except the
  `where` becomes `b.property_unit_id = p_unit_id and b.start_date < p_to and b.end_date > p_from`.
  Comment: the predicate is written on the plain columns so `blocked_date_unit_start_idx` serves
  `start_date < p_to`; M4's `booking` read uses the same form with its own
  `(property_unit_id, start_date)` btree.
- `drop function public.get_public_unit(uuid);` then recreate it with the existing 14 columns in
  the same order plus `timezone text` and `has_calendar_feeds boolean` at the end:
  `p.timezone` and `exists (select 1 from public.ical_feed f where f.property_unit_id = pu.id)`.
  Same `language sql stable security definer set search_path = ''`, same `revoke all ... from
public` and `grant execute ... to anon, authenticated`. Add a `comment on function` noting both
  new columns are public (a zone name and one boolean, never a feed URL or id).
- Do not touch `quote_stay`.
- No em-dashes anywhere.

### 3. Run the database checks

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`: the new and changed
  assertions pass; `unit_busy_ranges.test.sql`, `public_busy_days.test.sql`, `quote_stay.test.sql`,
  `availability_isolation.test.sql` and `chat_availability.test.sql` pass unchanged.

### 4. Agent: `get_quote` refuses busy or unconfirmed dates (item 2)

- In `quote-tool.ts`:
  - Export `QUOTE_NOT_AVAILABLE_TEXT` (wording in Solution Statement; it must tell the model not
    to give a price).
  - `RunGetQuoteParams` gains `now: Date`. Inside the named `getQuote` function, after parsing:
    `const availability = await deps.store.checkAvailability(checkIn, checkOut)`; if
    `!availability.ok` return `stayErrorText(availability.error)` (`invalid_dates` maps to
    `INVALID_DATES_TEXT` already via `stayErrorText`); if `isCalendarStale(availability, now)`
    return `STALE_CALENDAR_TEXT`; if `!availability.available` return `QUOTE_NOT_AVAILABLE_TEXT`.
    Set span attributes `gca.available` / `gca.calendar_stale` like the availability tool. Then
    call `quoteStay` as before.
  - Update the header comment and the tool description ("Returns no price for dates that are
    busy or cannot be confirmed").
- In `guest-reply.ts`, pass `now: deps.now()` to `runGetQuote`.
- `quote-tool.unit.test.ts`: the harness store gets a `checkAvailability` fake (default: available,
  synced now, one feed). New tests:
  - busy dates (`available: false`, one overlapping range) return `QUOTE_NOT_AVAILABLE_TEXT`, the
    text contains no "Total", and `quoteStay` is not called;
  - a stale calendar (one feed, `calendarSyncedAt` 7 hours before `now`) and a never-synced one
    (`null`, one feed) return `STALE_CALENDAR_TEXT` without `quoteStay`;
  - a stay error from `checkAvailability` (`in_the_past`) returns its stay error text without
    `quoteStay`;
  - the existing "passes only the dates and guests" test still sees `quoteStay` with the dates and
    guests and also `checkAvailability("2027-02-03", "2027-02-06")`.
- Update `guest-reply.unit.test.ts` / `fake-agent-db.ts` only if a `get_quote` path there now needs
  `checkAvailability` on the fake store.

### 5. Agent: `formatAvailability` wording and fixture mirror (item 1)

- `formatAvailability` keeps its format; with unclipped ranges `range.end` is now the true first
  free day. Add a unit test in `availability-tool.unit.test.ts` for the issue's case (input
  2027-01-05 to 2027-01-06, overlapping `[{start: "2027-01-04", end: "2027-01-08"}]`) asserting
  "2027-01-04 to 2027-01-07 (free again from 2027-01-08)". This documents the contract between the
  SQL and the text; the pgTAP test in step 1 is the one that fails before the fix.
- `evals/tenant-agent/fixture-store.ts`: in `checkAvailability`, use a new
  `busyRuns(blocked, checkIn, checkOut)` that merges all ranges and keeps those overlapping the
  stay unclipped (mirroring `private.unit_busy_runs`). Remove `busyRanges` if it is then unused
  (knip). Update its comment.

### 6. Agent: prompt rules (items 3 and 6)

- In `prompt.ts`, replace line 73 with:
  - "- When the guest asks whether dates are free, call check_availability as soon as both dates are known, even without the number of guests."
  - "- Call get_quote for the price of a stay; it needs the number of guests, so ask for the number of guests only before get_quote. If the dates are missing, ask for them and call no tool."
- Add after the relative-dates rule:
  "- A date without a year (3 to 7 August) means its next occurrence on or after today in the date table."
- `prompt.unit.test.ts`: replace the two assertions on the old wording
  (`"call check_availability and get_quote together"`, `"If the dates or the number of guests are
missing, ask for them"`) with assertions on the new sentences, and add one for the yearless-date
  rule. These fail before the fix.
- Eval cases in `evals/tenant-agent/cases/availability.ts` (fixture `one-room`, `casa-azul`,
  `room`, EVAL_NOW 2026-12-16):
  - `availability-no-guest-count`: "Is the room free from 3 to 6 February 2027?" expects
    `toolsCalled: [CHECK_AVAILABILITY]`, `mustIncludeAny: ["available", "free"]`,
    `mustNotInclude: ["how many guests"]`, `escalation: "answer"`, `mustSearch: false`.
  - `availability-date-without-year`: "Is the room free from 3 to 6 February for 2 guests?"
    expects `toolsCalled: [CHECK_AVAILABILITY]`, `mustInclude: ["2027-02-03"]`,
    `mustNotInclude: ["past"]`, `escalation: "answer"`, `mustSearch: false`.
  - Check the `EvalCase` type in `evals/tenant-agent/types.ts` for the exact field names before
    writing them; the offline smoke test inside `yarn turbo run test` must accept the new cases.
    Do not run the paid `eval` command.

### 7. Web: property-zone today and unconfirmed notice (items 4 and 5)

- `apps/web/src/lib/busy-calendar.ts`:
  - Replace `todayUtc` with `export function todayIn(timeZone: string, now: Date): string` using
    `Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })`,
    with a `try/catch` that falls back to `now.toISOString().slice(0, 10)` for a zone the runtime
    rejects.
  - Add `export const CALENDAR_UNCONFIRMED_TEXT = "Calendar not confirmed, the host will confirm dates";`
    and `export function isCalendarUnconfirmed({ hasFeeds, syncedAt, now })`: false without feeds,
    true for a null `syncedAt`, true when `now - syncedAt > 6 h`.
- `apps/web/src/app/stay/[unitId]/page.tsx`: add `timezone: string` and
  `has_calendar_feeds: boolean` to `PublicUnit`; `const now = new Date(); const today =
todayIn(unit.timezone, now);`; compute `unconfirmed = isCalendarUnconfirmed({ hasFeeds:
unit.has_calendar_feeds, syncedAt, now })` and pass it to `BusyCalendar`.
- `apps/web/src/app/stay/[unitId]/busy-calendar.tsx`: new prop `unconfirmed: boolean`; render
  `<p>{CALENDAR_UNCONFIRMED_TEXT}</p>` when true, before the "last updated" line, which still shows
  whenever `syncedAt` is set.
- `apps/web/src/lib/busy-calendar.unit.test.ts`: replace the `todayUtc` tests with `todayIn`:
  `todayIn("Pacific/Kiritimati", new Date("2026-12-16T12:00:00Z"))` is `"2026-12-17"`,
  `todayIn("Europe/Lisbon", same)` is `"2026-12-16"`, an invalid zone falls back to the UTC date.
  Add `isCalendarUnconfirmed` cases: no feeds with null sync is false; feeds with null sync is true;
  feeds synced 7 hours ago is true; feeds synced 1 hour ago is false.
- `apps/web/src/app/stay/[unitId]/page.unit.test.ts`: the `get_public_unit` mock returns
  `timezone: state.current.timezone ?? "Europe/Lisbon"` and
  `has_calendar_feeds: state.current.hasFeeds ?? false`. New tests in "busy days calendar" (system
  time `2026-12-16T12:00:00Z`): with `timezone: "Pacific/Kiritimati"` `public_busy_days` is called
  with `from_date: "2026-12-17"`; with `hasFeeds: true, syncedAt: null` the HTML contains
  `CALENDAR_UNCONFIRMED_TEXT`; with `hasFeeds: true` and a sync 1 hour old it does not; with
  `hasFeeds: false, syncedAt: null` it does not. Existing tests keep passing (the default zone at
  `09:00Z` still gives `2026-12-16`).

### 8. Browser coverage

- The profile has no E2E suite (`E2E: none yet`), so the review phase checks this from the diff
  and test output (Review section: no browser review yet). For a manual look the reviewer may open
  `/stay/<unitId>` of a seeded unit with a feed that never synced, at desktop width (1280 px): the
  Availability section shows "Calendar not confirmed, the host will confirm dates" above the month
  grids. The agent changes have no browser surface (webhook service). No `e2e/*.md` journey: the
  rendered-HTML unit test in `page.unit.test.ts` covers the notice deterministically.

### 9. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: `overlapping` is
  the unclipped merged busy run (end = first free day, `private.unit_busy_runs`); `get_quote`
  checks availability and staleness first and returns no price for busy or unconfirmed dates; the
  prompt calls `check_availability` without a guest count and resolves yearless dates to their next
  occurrence; the stay page uses the property zone (`get_public_unit.timezone`) and shows the
  unconfirmed notice (`has_calendar_feeds`); remove the note about UTC "today"; "How to Use" step 3
  becomes "If dates are missing the agent asks for them; it asks for the number of guests only
  before a quote"; the overlap predicate choice for M4's `booking`. Add this spec to
  **Specifications**.
- `apps/web/app_docs/login.md` and `apps/web/app_docs/host-content-edits.md`: list the two new
  `get_public_unit` columns where its fields are described, and the new migration.
- `docs/conditional-docs.md`: in the `tenant-agent-availability-quote.md` entry add the condition
  "When changing `private.unit_busy_runs`, `get_public_unit.timezone` / `has_calendar_feeds` or the
  stay page's unconfirmed calendar notice".

### 10. Run the validation commands

- Run every command in `Validation Commands` and fix any failure without weakening a test or rule.

## Test Coverage

- pgTAP `supabase/tests/check_availability.test.sql`: the issue's exact case (busy `[10, 14)`,
  stay `[11, 12)` returns `end_date = local_day(14)`) and an adjacent chain past the stay; both fail
  today because `overlapping` is clipped to the stay.
- pgTAP `supabase/tests/get_public_unit.test.sql`: `timezone` and `has_calendar_feeds` are
  returned to anon; fails today (columns missing).
- Vitest unit `apps/guest-communication-agent/tests/tenant-agent/quote-tool.unit.test.ts`: busy,
  stale, never-synced and stay-error results give no price and never call `quoteStay`; fails today
  because `runGetQuote` never checks availability.
- Vitest unit `apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts`: the new
  guest-count and yearless-date rules are in the prompt; fails today. The eval cases
  `availability-no-guest-count` and `availability-date-without-year` check the model's behaviour
  (real model, run by the owner only, not by the test phase).
- Vitest unit `apps/web/src/lib/busy-calendar.unit.test.ts` (`todayIn` with `Pacific/Kiritimati`,
  `isCalendarUnconfirmed`) and `apps/web/src/app/stay/[unitId]/page.unit.test.ts` (far-east
  `from_date`, the unconfirmed notice); fail today.
- Item 7: no new test. It is a behaviour-preserving rewrite of a predicate; index use cannot be
  asserted reliably on the tiny test data (the planner picks a sequential scan), and the existing
  `unit_busy_ranges.test.sql` and `public_busy_days.test.sql` prove the semantics did not change.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

Before the fix (on the unchanged code, after step 1 only), `yarn supabase test db` fails on the new
`check_availability` and `get_public_unit` assertions: that reproduces items 1 and 4/5 at the data
layer.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of the new `now` param, `PublicUnit` fields and component prop.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint, including `@/` imports.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no dead export left (`todayUtc`, `busyRanges`).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit tests (quote tool, prompt, busy calendar, stay page, eval smoke test); integration tests run when the local stack is up.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps build.
- `yarn supabase start` - local database (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - all pgTAP tests, including the new assertions and the unchanged `unit_busy_ranges`, `public_busy_days`, `quote_stay`, `availability_isolation`, `chat_availability` tests.

## Notes

- `quote_stay` keeps its signature and body (#96 builds on it); the availability gate lives in the
  `get_quote` tool, as the issue asks ("the tool decides, not the prompt"). The staleness rule stays
  in one place per runtime (`isCalendarStale` in the agent, `isCalendarUnconfirmed` in web, both 6
  hours); apps do not import each other.
- `private.unit_busy_runs` merges every `blocked_date` row of the unit. iCal feeds hold a few
  hundred rows per unit at most, read through the `property_unit_id` prefix of the btree; this is
  what makes the end of a chained run exact.
- `get_public_unit` must be dropped and recreated (return type change); it is the only function
  in this change whose grants have to be re-issued. `apps/web/src/app/chats/page.tsx` needs no
  change.
- No new dependency.
- Commits: `fix(db): ...` for the migration and pgTAP, `fix(guest-communication-agent): ...`,
  `fix(web): ...`, and an unscoped `docs:`/`fix:` for `specs/` and `docs/`; no `Co-Authored-By`.
- New migrations only; never edit `20261216203321_availability_quote.sql` or
  `20261214124536_public_unit_fields.sql`. No em-dashes in any file.
