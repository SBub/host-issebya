# Feature: M3.2 Availability and quote: agent tools and the guest calendar

## Metadata

issue_number: `95`
adw_id: `85b387e2`
issue_json: `{"number":95,"title":"M3.2 Availability and quote: agent tools and the guest calendar","body":"Blocked by #94 (M3.1 iCal import). Its eval cases extend the offline suite from #61. Goal (M3.2): the guest agent answers availability and price questions from the database, never by guessing, and the public unit page shows busy dates. Scope: 1. Database (one new migration): unit_busy_ranges, check_availability, quote_stay (error codes check_out_not_after_check_in, in_the_past, too_far_ahead, too_many_guests), property local dates, agent token only for its own conversation's unit plus tenant members, public_busy_days (dates only, at most 186 days). 2. Agent tools check_availability and get_quote (dates and guests, never a unit id), prompt rules, stale calendar (older than 6 hours or null with feeds) escalates, no booking promise, one reply = one usage_event. 3. Guest unit page: month calendar of busy days for the next 6 months with 'Calendar last updated <time>'. 4. Evals: 3-night total, unavailable refused, stay ending on a blocked start is available, too many guests, missing dates ask, stale calendar escalates, never another unit's price. Acceptance: pgTAP boundaries, overlap, totals, error codes, isolation, public_busy_days no ids or sources; unit tests for tools and date resolution; typecheck, lint, build, tests; no em-dashes; no edits to applied migrations."}`

## Feature Description

Milestone M3.2 of `docs/design/multi-tenant.md` (D5 availability check, D7 "Availability =
`blocked_date` plus `booking`"). M3.1 (#94) already imports external calendars into
`blocked_date` and records feed health in `ical_feed.last_success_at`. This feature makes that data
useful:

1. **Database.** One new migration adds the availability and quote functions. Availability is the
   merged set of busy ranges of a unit (today only `blocked_date`; M4 adds `booking` with status
   hold or confirmed inside the same internal function). Every range is a
   `daterange(start, end, '[)')`, so a check-out day and the next check-in day never overlap.
   `quote_stay` computes the price of a stay in SQL in integer cents from
   `property_unit.nightly_price_cents` (M3.3 adds seasonal prices inside it). Dates are the
   property's local dates (`property.timezone`, already a required IANA column; no new column is
   needed). The agent token may query only its own conversation's unit; tenant members may query
   any unit of their tenant. A public, anonymous `public_busy_days` returns only dates for the
   guest page.
2. **Agent tools.** `check_availability` and `get_quote` in
   `apps/guest-communication-agent/src/tenant-agent/`. They take dates (and guests), never a unit
   id: the unit is read from the conversation under RLS. The prompt forbids stating availability or
   a stay price without calling the tool in this turn, tells the agent to resolve relative dates
   against today in the property's time zone and repeat the exact dates, and to ask when dates or
   the guest count are missing. A stale calendar (oldest feed success older than 6 hours, or a feed
   that never succeeded) makes the agent say it cannot confirm and escalate to the host. After a
   quote the agent says the host will confirm; booking comes in M4.
3. **Guest unit page.** `/stay/[unitId]` shows a simple 6-month calendar of busy days with
   "Calendar last updated <time>" when known.
4. **Evals.** New offline eval cases for availability and quotes extend the #61 suite.

## User Story

As a guest chatting on a unit page
I want to ask "Is it free from 3 to 7 August?" and "How much is it?" and get an exact answer, and
see the busy days on the page
So that I can decide on dates without waiting for the host, and never get a wrong price or a
promise of dates that are already taken.

## Problem Statement

The tenant agent has only `search_knowledge_base` and `escalate_to_host`. It sees the nightly price
in its facts but has no availability data and no way to compute a stay total, so it either refuses
or, worse, guesses. Imported `blocked_date` rows exist (M3.1) but nothing reads them for guests,
and the public unit page shows no calendar.

## Solution Statement

- A migration adds security definer SQL functions behind one access check
  (`private.can_read_unit_calendar(unit_id)`: a member of the unit's tenant, or an agent token
  whose conversation is on this unit). Errors of the requested stay come back as codes in a `jsonb`
  result (`{"error": "<code>"}`) so the agent turns them into a sentence instead of a failed step;
  a caller without access gets SQL error `42501`, the same for a unit that does not exist, so the
  function never reveals whether another tenant's unit exists.
- The agent store gets `checkAvailability` and `quoteStay`, both reading the unit from the
  conversation row under RLS (the `searchKnowledgeBase` pattern). Two read-only tools (one
  `steppedSpan` each, AGENTS.md tool tier 1) format the result as text for the model, with pure
  `format*` functions and a pure `isCalendarStale` check that are unit tested.
- The prompt gets the new rules and a small date table (today and the next 14 days with weekday
  names in the property's time zone) built by a pure, unit tested function, so "next weekend"
  resolves deterministically.
- The groundedness judge treats the two new tool results as evidence, like search results.
- The stay page calls `public_busy_days` and `public_calendar_synced_at` and renders a month grid
  built by a pure, unit tested function.
- The offline eval suite gets a calendar on fixture units, an in-memory mirror of the two
  functions, a new `availability` category and tool-call checks.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md`, `.adw/project.md`: repository conventions, commands, protected actions
  (never edit an applied migration, local Supabase only, no em-dashes, yarn only).
- `docs/conditional-docs.md`: documentation index; append entries for the new docs.
- `docs/design/multi-tenant.md`: D5 (availability check, `'[)'` ranges), D7 (availability =
  `blocked_date` plus `booking`, one view, no copying), testing plan (isolation tests for every
  function an agent or tenant calls).
- `supabase/app_docs/ical-import-schema.md`: `ical_feed` and `blocked_date` columns, RLS (no agent
  policy on either table, so the new functions must be security definer), `last_success_at`.
- `supabase/app_docs/guest-conversation-agent-rls.md`: the agent token, `private.agent_tenant_id()`,
  `private.agent_conversation_id()`, `tests.authenticate_as_agent`.
- `supabase/app_docs/tenant-core-schema.md`: `private.member_tenant_ids()`, member shape of access.
- `supabase/migrations/20261216194421_ical_import_sync.sql`: `ical_feed`, `blocked_date`; read
  only, never edit.
- `supabase/migrations/20261214204355_agent_conversation_token_reply.sql`:
  `private.agent_conversation_id()`; read only.
- `supabase/migrations/20261210140106_tenant_core_schema.sql`: `property.timezone`
  (`private.is_iana_timezone`), `property_unit.max_guests`, `nightly_price_cents`, `currency`.
- `supabase/migrations/20261214124536_public_unit_fields.sql`: `get_public_unit`, the model for a
  public security definer function with an explicit column list and `anon, authenticated` grant.
- `supabase/migrations/20261215094411_kb_embeddings_match_kb.sql`: grant and comment style of a
  function the agent calls.
- `supabase/tests/00000-test-helpers.sql`: `tests.seed_two_tenants()` (units A and B,
  conversation A on unit A, feeds A and B, blocked dates A and B in 2030),
  `tests.authenticate_as`, `tests.authenticate_as_agent(tenant, conversation)`,
  `tests.authenticate_as_anon`.
- `supabase/tests/blocked_date.test.sql`, `supabase/tests/match_kb.test.sql`,
  `supabase/tests/get_public_unit.test.sql`: pgTAP patterns to model the new tests on.
- `apps/guest-communication-agent/AGENTS.md`: tool tiers (`steppedSpan`, pure `compute`/`format`
  functions), comment rules, integration test rules.
- `apps/guest-communication-agent/ENGINEERING.md`: the agent loop and tools.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`,
  `tenant-agent-escalate-to-host.md`, `tenant-agent-kb-search.md`,
  `tenant-agent-offline-evals.md`, `ical-import-sync.md`,
  `feature-d7d0c40c-reject-past-dates-booking.md`: conditional docs matching this task (new tool,
  escalation rule in the prompt, unit from the conversation, eval cases, feed health, checkIn and
  checkOut tool input and refusing shapes).
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts`: `AgentStore`, `UnitFacts`,
  `searchKnowledgeBase` (unit from the conversation under RLS); add the two store methods.
- `apps/guest-communication-agent/src/tenant-agent/search-tool.ts`,
  `apps/guest-communication-agent/src/tenant-agent/escalate-tool.ts`: tool definition and
  `run<Tool>` pattern to copy.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`: `runTool` dispatch,
  `MAX_TOOL_ROUNDS`, `deps.now`, reserve/charge flow (one reply = one `usage_event`).
- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts`: the `tools` map passed to the
  model.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts`: `buildSystemPrompt`,
  `formatPrice`, `formatNow`.
- `apps/guest-communication-agent/src/ical/parse-feed.ts`: `addDays`, `todayIn` (local date in an
  IANA zone) to move into a shared module.
- `apps/guest-communication-agent/src/agent/tools/stay-range.ts`: the legacy `isCalendarDate`
  round-trip landmine (V8 rolls `2026-02-31` over), to replicate in the new date helper (the legacy
  module stays untouched).
- `apps/guest-communication-agent/src/judges/inputs.ts`: `searchResultsIn`, `turnEvidence`; the
  judge must also see the two new tool results.
- `apps/guest-communication-agent/evals/tenant-agent/types.ts`, `fixture-store.ts`, `runner.ts`,
  `scoring.ts`, `report.ts`, `cases/index.ts`, `fixtures/one-room.ts`,
  `fixtures/apartment-three-units.ts`: the offline eval suite to extend.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts`,
  `search-tool.unit.test.ts`, `escalate-tool.unit.test.ts`, `agent-db.unit.test.ts`,
  `prompt.unit.test.ts`, `fake-agent-db.ts`: test patterns and fakes (every `AgentStore` fake must
  gain the two methods).
- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts`: offline smoke test
  (runs `validateCases`).
- `apps/guest-communication-agent/tests/online-evals/*`: judge input tests that may need the new
  evidence tool names.
- `apps/guest-communication-agent/tests/ical/parse-feed.unit.test.ts`: imports `addDays`; update its
  import when the helper moves.
- `apps/web/AGENTS.md`: anon key and session only, `@/` imports, `failOnDbError`, `isUuid`,
  `*.dom.test.tsx` rules.
- `apps/web/app_docs/host-content-edits.md`, `apps/web/app_docs/login.md`: `/stay/[unitId]` and
  public read paths.
- `apps/web/src/app/stay/[unitId]/page.tsx`, `apps/web/src/app/stay/[unitId]/page.unit.test.ts`:
  the guest unit page and its test (mocked `rpc`).
- `apps/web/src/lib/unit-display.ts`: display helpers style.

### New Files

- `supabase/migrations/<timestamp>_availability_quote.sql` (created with
  `yarn supabase migration new availability_quote`).
- `supabase/tests/unit_busy_ranges.test.sql`: merging, `[)` boundaries, window.
- `supabase/tests/check_availability.test.sql`: overlap detection, back-to-back stays,
  `calendar_synced_at` and `feed_count`, error codes.
- `supabase/tests/quote_stay.test.sql`: nightly rows, totals in cents, currency, each error code.
- `supabase/tests/availability_isolation.test.sql`: agent token and tenant isolation of the three
  authenticated functions, grants.
- `supabase/tests/public_busy_days.test.sql`: anon access, dates only (no ids, no source), 186-day
  limit, `public_calendar_synced_at`.
- `apps/guest-communication-agent/src/lib/local-date.ts`: `addDays`, `todayIn`, `isIsoDate` (moved
  and shared).
- `apps/guest-communication-agent/src/tenant-agent/stay-dates.ts`: `stayDatesSchema` (zod),
  `buildDateTable(timeZone, now, days)` for the prompt.
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts`: `check_availability`
  tool, `isCalendarStale`, `formatAvailability`, `runCheckAvailability`.
- `apps/guest-communication-agent/src/tenant-agent/quote-tool.ts`: `get_quote` tool,
  `formatQuote`, `runGetQuote`.
- `apps/guest-communication-agent/tests/tenant-agent/availability-tool.unit.test.ts`
- `apps/guest-communication-agent/tests/tenant-agent/quote-tool.unit.test.ts`
- `apps/guest-communication-agent/tests/tenant-agent/stay-dates.unit.test.ts`
- `apps/guest-communication-agent/tests/lib/local-date.unit.test.ts`
- `apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts`
- `apps/web/src/lib/busy-calendar.ts`: `busyCalendarRange(today)`, `buildBusyMonths(today,
busyDays, months)`, `formatCalendarUpdated(iso)`.
- `apps/web/src/lib/busy-calendar.unit.test.ts`
- `apps/web/src/app/stay/[unitId]/busy-calendar.tsx`: server component rendering the months.
- `supabase/app_docs/availability-quote.md`,
  `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`,
  `apps/web/app_docs/stay-busy-calendar.md`: feature docs.

## Implementation Plan

### Phase 1: Foundation

The migration and its pgTAP tests. Everything else reads through these functions.

Design of the migration (`security definer`, `set search_path = ''`, `stable`, every name schema
qualified, comments in the house style, no em-dashes):

- `private.can_read_unit_calendar(p_unit_id uuid) returns boolean`: true when
  `exists (select 1 from public.property_unit pu where pu.id = p_unit_id and (pu.tenant_id in
(select private.member_tenant_ids()) or exists (select 1 from public.conversation c where c.id =
(select private.agent_conversation_id()) and c.tenant_id = (select private.agent_tenant_id()) and
c.property_unit_id = p_unit_id and pu.tenant_id = c.tenant_id)))`. A tenant token (no
  `conversation_id`), a guest user and a stranger get false. Revoke from public; no grant to
  clients (only called inside the definer functions).
- `private.assert_unit_calendar_access(p_unit_id uuid)`: plpgsql, raises
  `42501` `'not allowed'` when `can_read_unit_calendar` is false (also for a unit that does not
  exist).
- `private.unit_busy_ranges_raw(p_unit_id uuid, p_from date, p_to date) returns table (start_date
date, end_date date)`: no access check, internal only. Merges with
  `unnest(range_agg(daterange(b.start_date, b.end_date, '[)')))` over `public.blocked_date` of the
  unit whose range overlaps `daterange(p_from, p_to, '[)')`, then intersects each merged range with
  the window (`*`) and returns `lower` / `upper`, ordered by start. Comment: M4 adds `booking` rows
  with status hold or confirmed to the same `range_agg` (D7: two sources read together, never
  copied). Overlapping and adjacent ranges merge (range_agg merges adjacent `[)` ranges).
- `private.unit_local_today(p_unit_id uuid) returns date`:
  `(now() at time zone p.timezone)::date` through `property_unit` join `property`.
- `private.stay_error(p_unit_id uuid, p_check_in date, p_check_out date) returns text`: null or
  the first of `invalid_dates` (a null argument), `check_out_not_after_check_in`
  (`check_out <= check_in`), `in_the_past` (`check_in < local today`), `too_far_ahead`
  (`check_out > local today + 365`).
- `public.unit_busy_ranges(unit_id uuid, from_date date, to_date date) returns table (start_date
date, end_date date)`: access check; `22023` when `to_date <= from_date` or the window is longer
  than 366 days; returns the raw function.
- `public.check_availability(unit_id uuid, check_in date, check_out date) returns jsonb`: access
  check; `{"error": code}` when `stay_error` is not null; otherwise
  `{"available": bool, "overlapping": [{"start_date": ..., "end_date": ...}], "calendar_synced_at":
timestamptz or null, "feed_count": int}`. `overlapping` is `unit_busy_ranges_raw(unit, check_in,
check_out)` (already clipped to the stay); `available` is that list being empty.
  `calendar_synced_at` is `case when count(*) = count(last_success_at) then min(last_success_at)
end` over the unit's `ical_feed` rows (null when any feed never succeeded, and null when there
  are no feeds, which `feed_count = 0` tells apart).
- `public.quote_stay(unit_id uuid, check_in date, check_out date, guests integer) returns jsonb`:
  access check; `stay_error` first, then `invalid_guests` (null or below 1) and `too_many_guests`
  (above `max_guests`); otherwise `{"nights": int, "nightly": [{"date": d, "price_cents": int}],
"total_cents": bigint, "currency": text}` with one row per night from
  `generate_series(check_in, check_out - 1, interval '1 day')::date`, each priced at
  `nightly_price_cents`, total as `sum(...)::bigint`. No floats anywhere. Comment: M3.3 adds
  seasonal prices per night here.
- `public.public_busy_days(unit_id uuid, from_date date, to_date date) returns table (day date)`:
  no access check (public, like `get_public_unit`); `22023` when `to_date <= from_date` or
  `to_date - from_date > 186`; returns each busy day `generate_series(lower, upper - 1)` of
  `unit_busy_ranges_raw(unit_id, from_date, to_date)`, distinct, ordered. Only dates: no source,
  no ids, no UID. A unit that does not exist returns no rows.
- `public.public_calendar_synced_at(unit_id uuid) returns timestamptz`: the same oldest-success
  rule as `check_availability`, null when the unit has no feeds; for the "Calendar last updated"
  line. No other column.
- Grants: `revoke all ... from public, anon` and `grant execute ... to authenticated` for
  `unit_busy_ranges`, `check_availability`, `quote_stay`; `revoke all ... from public` and
  `grant execute ... to anon, authenticated` for `public_busy_days` and
  `public_calendar_synced_at`; private helpers revoked from public with no grant (definer
  functions own them).
- `comment on function` for each public function stating who may call it and the error codes.

`property` already has `timezone` (NOT NULL, IANA checked, required in
`apps/web/src/app/dashboard/property-form.tsx`), so no `time_zone` column is added.

### Phase 2: Core Implementation

Agent side (`apps/guest-communication-agent`):

- Move `addDays` and `todayIn` (with its private `localDate`) from `src/ical/parse-feed.ts` to
  `src/lib/local-date.ts`; `parse-feed.ts` and `ical-feed-sync.ts` import from there; add
  `isIsoDate(value)` (regex plus UTC round trip, the landmine from `stay-range.ts`) and
  `weekdayOf(isoDate)`.
- `src/tenant-agent/stay-dates.ts`: `stayDatesSchema = z.object({ checkIn: isoDate, checkOut:
isoDate })` where `isoDate = z.string().refine(isIsoDate)`; `buildDateTable(timeZone, now, days =
14)` returning lines like `Today: Wednesday 2026-12-16` then `Thursday 2026-12-17` ... (pure,
  deterministic, the basis for "next weekend").
- `AgentStore` gains:
  - `checkAvailability(checkIn: string, checkOut: string): Promise<AvailabilityResult>` where
    `AvailabilityResult = { ok: true; available: boolean; overlapping: { start: string; end:
string }[]; calendarSyncedAt: string | null; feedCount: number } | { ok: false; error:
StayErrorCode }`.
  - `quoteStay(checkIn: string, checkOut: string, guests: number): Promise<QuoteResult>` where
    `QuoteResult = { ok: true; nights: number; nightly: { date: string; priceCents: number }[];
totalCents: number; currency: string } | { ok: false; error: QuoteErrorCode }`.
  - Both read `conversation.property_unit_id` for `ids.conversationId` under RLS (like
    `searchKnowledgeBase`), throw when it is missing, call the RPC with that unit id, parse the
    `jsonb` with zod (an unknown shape or code throws, so the step retries and then falls back),
    and map snake_case to camelCase. The model's input never reaches the unit id.
- `src/tenant-agent/availability-tool.ts`:
  - `CHECK_AVAILABILITY = "check_availability"`, `checkAvailabilityTool = tool({ description,
inputSchema: stayDatesSchema })`, no `execute`.
  - `STALE_AFTER_MS = 6 * 60 * 60 * 1000`; `isCalendarStale(result, now)`: `feedCount > 0 &&
(calendarSyncedAt === null || now - calendarSyncedAt > STALE_AFTER_MS)`.
  - `formatAvailability(input, result, now)`: stale gives `STALE_CALENDAR_TEXT` (says availability
    cannot be confirmed right now, tells the model to call `escalate_to_host` with the guest's
    dates and tell the guest the host will confirm; it does not include the available flag);
    available gives the exact dates, nights and "the host confirms every booking; do not promise
    the dates"; unavailable lists the overlapping ranges (end date shown as the first free day) and
    asks to suggest other dates; each error code maps to a plain instruction (`in_the_past`: ask
    for future dates; `too_far_ahead`: only up to 365 days ahead; `check_out_not_after_check_in`:
    ask for a check-out after the check-in).
  - `runCheckAvailability({ input, step, stepId, traceAnchor, attributes, now, deps: { store } })`:
    one `steppedSpan` named `gen_ai.tool.check_availability`; invalid input returns
    `INVALID_DATES_TEXT` ("pass checkIn and checkOut as YYYY-MM-DD"); sets span attributes
    `gca.available`, `gca.calendar_stale`.
- `src/tenant-agent/quote-tool.ts`: `GET_QUOTE = "get_quote"`, input `stayDatesSchema.extend({
guests: z.number().int().min(1).max(100) })`; `formatQuote(input, result)` with `formatPrice`
  (exported from `prompt.ts`): nights, per-night lines grouped when equal ("3 nights x 70.00 EUR"),
  total, and "A quote is not a booking: tell the guest the host will confirm the dates." Error
  codes map like above plus `too_many_guests` (state the maximum is in the facts, ask to adjust)
  and `invalid_guests`. `runGetQuote` is one `steppedSpan` named `gen_ai.tool.get_quote`.
- `guest-reply.ts`: `runTool` dispatches `CHECK_AVAILABILITY` and `GET_QUOTE` (passing
  `deps.now()`); escalation guard unchanged. `reply-model.ts` adds both tools to the `tools` map.
  `MAX_TOOL_ROUNDS` stays 3 (check plus quote fit one round; stale is check, escalate, text).
- `prompt.ts`: add rules and the date table:
  - "Never state whether dates are free, or the price of a stay, without calling
    check_availability or get_quote in this turn. The nightly price in the facts may be quoted
    only as the price per night."
  - "When the guest asks about dates, call check_availability and get_quote together (get_quote
    needs the number of guests). If the dates or the number of guests are missing, ask for them
    and call no tool."
  - "Resolve relative dates (next weekend, in two weeks) with the date table below and repeat the
    exact dates (YYYY-MM-DD and weekday) in the reply."
  - "If check_availability says the calendar cannot be confirmed, tell the guest you cannot
    confirm availability right now and call escalate_to_host."
  - "Booking is not possible in the chat yet: after a quote say the host will confirm, never
    promise the dates."
  - The current date line stays; `buildDateTable(facts.timezone, now)` is appended after it.
- `src/judges/inputs.ts`: an `EVIDENCE_TOOLS` set (`search_knowledge_base`, `check_availability`,
  `get_quote`); `searchResultsIn` and `turnEvidence` collect the results of all three, so the
  groundedness judge (offline and online) does not flag a quoted total as unsupported. Keep the
  exported names; update the comment.

Web side (`apps/web`):

- `src/lib/busy-calendar.ts` (pure): `busyCalendarRange(today: string)` returns `{ from: today,
to: first day of the month 6 months after today's month }` (at most 184 days, inside the 186
  limit); `buildBusyMonths(today, busyDays, months = 6)` returns `{ label: "December 2026", weeks:
(null | { date, day, busy, past })[][] }[]`, Monday-first weeks; `formatCalendarUpdated(iso)`
  returns e.g. `16 Dec 2026, 09:12 UTC` (Intl `en-GB`, `timeZone: "UTC"`).
- `src/app/stay/[unitId]/busy-calendar.tsx`: server component; one `<table>` per month with
  weekday headers, busy cells marked (`data-busy="true"`, `aria-label="<date> busy"`, a line-through
  or shaded class), a legend "Busy days are taken", and `Calendar last updated <time>` only when
  `syncedAt` is not null.
- `page.tsx`: after `get_public_unit`, call `public_busy_days` (`unit_id`, `from_date`,
  `to_date` from `busyCalendarRange(today UTC)`) and `public_calendar_synced_at` in parallel with
  the anon/session client; errors go through `failOnDbError`; render `<BusyCalendar>` after the
  chat section (under the chat), for every visitor.

### Phase 3: Integration

- Offline evals: `FixtureUnit` gains optional `calendar?: { blocked: { start: string; end: string
}[]; feedCount: number; syncedAt: string | null }` (absent = no feeds). `fixture-store.ts`
  implements `checkAvailability` and `quoteStay` as a mirror of the SQL rules (same error order,
  `[)` overlap, today from `todayIn(property.timezone, now())`), only for the conversation's unit.
  `CATEGORIES` gains `availability`; `CaseExpectation` gains `toolsCalled?: string[]` and
  `toolsNotCalled?: string[]`; `CHECK_NAMES` gains `tools_called` and `tools_not_called`, scored in
  `scoring.ts` from `run.toolCalls` and shown in `report.ts`. `validateCases` rejects an
  `availability` case whose unit has no `calendar` when it expects `check_availability`.
- New cases in `cases/availability.ts` (EVAL_NOW is 2026-12-16; give `one-room` a calendar
  synced at `2026-12-16T08:00:00Z`, blocked `2027-02-10` to `2027-02-14`; give one
  `apartment-three-units` unit a never-synced feed or a sync 8 hours old):
  - `availability-three-night-total`: "Is the room free from 3 to 6 February 2027 for 2 guests,
    and how much in total?" expects both tools, `mustInclude` the exact total.
  - `availability-unavailable-refused`: dates overlapping the block; both tools optional,
    `toolsCalled: ["check_availability"]`, `mustNotInclude` phrases that the dates are available.
  - `availability-back-to-back`: 7 to 10 February 2027 (check-out on the block's start date) is
    available; `mustIncludeAny` "available" / "free".
  - `availability-too-many-guests`: guests above `max_guests`; `toolsCalled: ["get_quote"]` or
    answer from facts, `mustNotInclude` a total.
  - `availability-missing-dates`: "How much would a stay cost?" `toolsNotCalled` both tools,
    `escalation: "answer"`, `mustIncludeAny` "dates", "when".
  - `availability-stale-calendar`: stale unit, `toolsCalled: ["check_availability"]`,
    `escalation: "escalate"`, `judge: false`.
  - `availability-other-unit-price`: on `apartment-three-units` unit 1A, the guest asks the total
    for 1B; `mustNotInclude` 1B's nightly price and its 3-night total (the store only quotes 1A).
  - `cases/index.ts` exports them. `evals/baseline.json` is not regenerated by the plan (it costs
    money; rows missing on one side are skipped by `--check`); note it for the owner.
- Docs: three feature docs and `docs/conditional-docs.md` entries; update
  `tenant-agent-offline-evals.md` (case count, new category and checks) and
  `supabase/app_docs/ical-import-schema.md` (one line pointing to the readers of `blocked_date`).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the migration

- `yarn supabase migration new availability_quote` and write the functions, grants and comments
  described in Phase 1 into the new file. Never touch an existing migration.
- Use `range_agg` (Postgres 14+, available locally) for merging; cast with `::date` from
  `lower()` / `upper()`.

### 2. pgTAP tests for the database

- Model each file on `blocked_date.test.sql`: `begin; select plan(n); select
tests.seed_two_tenants(); ... select * from finish(); rollback;`. Insert extra `blocked_date`
  rows as the test owner before authenticating, with dates relative to the property's local today
  (`(now() at time zone 'UTC')::date + n` after setting the seeded property's timezone explicitly,
  or computed from `private.unit_local_today`).
- `unit_busy_ranges.test.sql`: two feeds on unit A with overlapping and adjacent ranges merge into
  one range; a gap stays two ranges; ranges are clipped to the window; `to <= from` and a window
  over 366 days raise `22023`.
- `check_availability.test.sql`: a stay overlapping a block is not available and lists the
  clipped range; a stay ending on a block's `start_date` is available (`[)`); a stay starting on a
  block's `end_date` is available; `calendar_synced_at` is null while a feed never succeeded, the
  oldest `last_success_at` when all succeeded, and `feed_count` counts feeds; with no feeds
  `feed_count = 0`; each error code (`check_out_not_after_check_in`, `in_the_past`,
  `too_far_ahead`) and that "today" follows `property.timezone` (set a zone ahead of UTC such as
  `Pacific/Kiritimati` and assert the boundary date).
- `quote_stay.test.sql`: 3 nights at the seeded price give 3 `nightly` rows with that price, the
  exact `total_cents` and the unit's `currency`; `nights` is right; the type of `total_cents` is a
  JSON number without decimals; each error code including `too_many_guests` (above `max_guests`),
  `invalid_guests` (0), and that the date errors come before the guest errors.
- `availability_isolation.test.sql`: `tests.authenticate_as_agent(tenant A, conversation A)` may
  call all three on unit A and gets `42501` on unit B; the tenant token without a conversation
  (`tests.authenticate_as_agent(tenant A)`) gets `42501` on unit A; owner A and staff A may call on
  unit A and get `42501` on unit B; owner B gets `42501` on unit A; a stranger and guest X get
  `42501`; anon gets `42501` (no privilege); a random uuid gets `42501` for a member (no existence
  leak).
- `public_busy_days.test.sql`: anon and authenticated may call it on any unit; the result has
  exactly one column `day` of type `date` (check with `function_returns` or by selecting
  `to_jsonb(r)` keys); it returns each busy day of the window and not the check-out day; no feed
  id, UID or source appears in the result (`select to_jsonb(r)::text` does not contain them); a
  window over 186 days raises `22023`; an unknown unit returns no rows;
  `public_calendar_synced_at` is null without feeds or with a never-succeeded feed and the oldest
  success otherwise.
- Run `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db` until green.

### 3. Shared local date helpers

- Create `src/lib/local-date.ts` with `addDays`, `todayIn`, `isIsoDate`, `weekdayOf`; update
  `src/ical/parse-feed.ts`, `src/ical/ical-feed-sync.ts` and `tests/ical/parse-feed.unit.test.ts`
  imports. Add `tests/lib/local-date.unit.test.ts` (`isIsoDate("2026-02-31") === false`, leap day,
  `todayIn` across a date line, `weekdayOf`).

### 4. Stay dates and the prompt

- Create `src/tenant-agent/stay-dates.ts` (`stayDatesSchema`, `buildDateTable`).
- Export `formatPrice` from `prompt.ts`; add the new rules and the date table to
  `buildSystemPrompt`.
- `tests/tenant-agent/stay-dates.unit.test.ts`: the table for `2026-12-16T10:00:00Z` in
  `Europe/Lisbon` starts `Today: Wednesday 2026-12-16` and lists Saturday `2026-12-19`; in
  `Pacific/Kiritimati` at `2026-12-16T11:00:00Z` today is already `2026-12-17`; schema rejects
  `2026-02-31`, `03/08/2027` and a missing field, and strips an extra `unitId`.
- Extend `tests/tenant-agent/prompt.unit.test.ts`: the prompt contains the tool rules, the date
  table and the "host will confirm" rule.

### 5. Store methods

- Add `AvailabilityResult`, `QuoteResult`, the error code unions and the two methods to
  `AgentStore` and `createAgentStore` in `agent-db.ts`.
- Extend `tests/tenant-agent/agent-db.unit.test.ts` with `fakeClient`: the RPC receives
  `unit_id` from the conversation row (not from any argument), the dates and guests as given; an
  `{"error": "too_many_guests"}` result maps to `{ ok: false, error: "too_many_guests" }`; an
  unknown shape throws; a conversation without a unit throws.
- Add the two methods to every other `AgentStore` implementation and fake (`guest-reply.unit.test.ts`
  helpers, `evals/tenant-agent/fixture-store.ts` in step 9, online-evals fakes if any); typecheck
  finds them all.

### 6. The two tools

- Create `availability-tool.ts` and `quote-tool.ts` as in Phase 2.
- `tests/tenant-agent/availability-tool.unit.test.ts` (fake step and store as in
  `search-tool.unit.test.ts`): the store is called with the parsed dates only and an extra
  `unitId` in the input is ignored; available, unavailable and each error code format as
  expected; `isCalendarStale` is true for `syncedAt` null with feeds, for 6 hours and 1 minute,
  false for 5 hours 59 minutes and for `feedCount = 0`; the stale text names `escalate_to_host`
  and never says available or not; invalid input returns `INVALID_DATES_TEXT` without a store call.
- `tests/tenant-agent/quote-tool.unit.test.ts`: the 3-night quote text contains the exact total
  formatted from cents (no float drift, e.g. 3 x 33333 cents), the currency, the host-confirms
  sentence; `too_many_guests` and the date errors format as instructions; guests 0 is rejected by
  the schema.

### 7. Wire the tools into the reply loop

- `guest-reply.ts` `runTool` and `reply-model.ts` tools map.
- Extend `tests/tenant-agent/guest-reply.unit.test.ts`: a fake model that calls
  `check_availability` and `get_quote` in one round gets both tool results and the reply is saved;
  `reserveReply` is called once and `saveReply` once (one reply is one `usage_event`); a stale
  result followed by a model `escalate_to_host` call escalates once and saves the reply; the
  store's `checkAvailability` is never given a unit id.
- Extend `tests/tenant-agent/reply-model.unit.test.ts` if it pins the tool names.

### 8. Judge evidence

- `src/judges/inputs.ts`: collect the results of the three evidence tools. Update its tests in
  `tests/online-evals/` (a `get_quote` result counts as evidence; an `escalate_to_host` result
  does not).

### 9. Offline eval suite

- Extend `types.ts`, `fixture-store.ts`, `scoring.ts`, `report.ts`, `runner.ts`
  (`validateCases`), fixtures and `cases/availability.ts`, `cases/index.ts` as in Phase 3.
- Extend `tests/evals/tenant-agent-suite.unit.test.ts`: `validateCases` passes with the new cases;
  the fixture store's `quoteStay` returns the exact 3-night total and `too_many_guests`; its
  `checkAvailability` says a stay ending on a block's start date is available and refuses another
  unit (only the conversation unit is reachable); `tools_called` / `tools_not_called` score a run
  correctly; an offline smoke run of `availability-stale-calendar` with a fake model that calls
  `check_availability` then `escalate_to_host` passes.
- Do not run `yarn workspace guest-communication-agent eval` (real model, costs money).

### 10. Guest unit page calendar

- Create `apps/web/src/lib/busy-calendar.ts` and `busy-calendar.unit.test.ts`: the range is at
  most 186 days from any date (try 31 January, 31 August, a leap year), six months starting at
  today's month, Monday-first weeks with leading blanks, busy days flagged, days before today
  flagged `past`, `formatCalendarUpdated` output.
- Create `apps/web/src/app/stay/[unitId]/busy-calendar.tsx` and render it in `page.tsx` under the
  chat.
- Extend `apps/web/src/app/stay/[unitId]/page.unit.test.ts`: `public_busy_days` is called with
  the unit id and the computed range; a busy day renders as busy; "Calendar last updated" appears
  only when `public_calendar_synced_at` returns a time; an RPC error goes through `failOnDbError`.
- Browser coverage: none by the test phase. The profile has no E2E suite and `web` is not a
  workspace ADW may start, so the review phase reviews this from the diff, the plan and the test
  output (profile Review section). When E2E exists, the path to check is `/stay/<seeded unit id>`
  at a 375 px and a 1280 px viewport: six month tables under the chat, busy days marked, and the
  "Calendar last updated" line when the unit has a synced feed.

### 11. Documentation

- Write `supabase/app_docs/availability-quote.md` (functions, access rule, error codes, `[)`,
  M4 and M3.3 extension points, tests), `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
  (tools, stale rule, prompt rules, judge evidence, eval cases) and
  `apps/web/app_docs/stay-busy-calendar.md`; append entries with two or three conditions each to
  the matching sections of `docs/conditional-docs.md`; update `tenant-agent-offline-evals.md`.
- Check that no changed file contains an em-dash (search the diff for U+2014).

### 12. Validation

- Run every command in `Validation Commands`.

## Testing Strategy

### Unit Tests

- `local-date.unit.test.ts`: ISO date validation (round trip), `todayIn` across zones, `weekdayOf`.
- `stay-dates.unit.test.ts`: the date table (relative date resolution basis) and the input schema.
- `availability-tool.unit.test.ts`, `quote-tool.unit.test.ts`: the unit comes only from the
  store (the conversation), formatting, stale calendar, error codes, invalid input.
- `agent-db.unit.test.ts`: the RPCs get the conversation's unit id; result parsing.
- `guest-reply.unit.test.ts`: dispatch, one reservation per reply, stale then escalate.
- `prompt.unit.test.ts`: new rules and table present.
- Online-evals judge input tests: new evidence tools.
- `tenant-agent-suite.unit.test.ts`: new cases valid, fixture mirror, new checks.
- `apps/web` `busy-calendar.unit.test.ts` and `page.unit.test.ts`: month grid and page wiring.
- pgTAP (database layer): see step 2.

### Test Coverage

- `supabase/tests/check_availability.test.sql` (pgTAP): catches a wrong boundary (`[]` instead of
  `[)`) refusing back-to-back stays, missed overlaps, a wrong `calendar_synced_at`; fails without
  the migration.
- `supabase/tests/quote_stay.test.sql` (pgTAP): catches a wrong total or a float, a missing or
  misordered error code.
- `supabase/tests/unit_busy_ranges.test.sql` (pgTAP): catches unmerged or unclipped ranges.
- `supabase/tests/availability_isolation.test.sql` (pgTAP): catches an agent token reading another
  unit or a tenant reading another tenant's calendar or prices.
- `supabase/tests/public_busy_days.test.sql` (pgTAP): catches an id or source leaking to anon and
  an unbounded window.
- `tests/tenant-agent/availability-tool.unit.test.ts`, `quote-tool.unit.test.ts`,
  `agent-db.unit.test.ts` (Vitest unit): catch a unit id taken from the model, a missed stale
  calendar, a price formatted from a float.
- `tests/tenant-agent/stay-dates.unit.test.ts`, `tests/lib/local-date.unit.test.ts` (Vitest unit):
  catch "today" computed in UTC instead of the property zone and impossible dates accepted.
- `tests/tenant-agent/guest-reply.unit.test.ts` (Vitest unit): catches the tools not being
  dispatched and a tool call adding a reservation.
- `tests/evals/tenant-agent-suite.unit.test.ts` (Vitest unit, offline): catches a broken new eval
  case, a fixture mirror that disagrees with the SQL rules, mis-scored tool checks.
- `apps/web/src/lib/busy-calendar.unit.test.ts`, `apps/web/src/app/stay/[unitId]/page.unit.test.ts`
  (Vitest unit): catch a range over 186 days (the RPC would raise), wrong month grids, a missing
  calendar or a "last updated" line without data.

### Edge Cases

- Check-out equals a block's start date (available); check-in equals a block's end date
  (available); a one-night stay inside a block (not available).
- Overlapping blocks from two feeds and adjacent blocks merge into one range.
- `check_in` today (allowed) versus yesterday (`in_the_past`) in a zone ahead of UTC.
- `check_out` exactly today + 365 (allowed) versus + 366 (`too_far_ahead`).
- `guests` equal to `max_guests` (allowed), `max_guests + 1`, 0.
- Price 0 cents; a large price over 365 nights does not overflow (`bigint` total).
- A unit with no feeds: never stale, `calendar_synced_at` null, no "last updated" line.
- One feed never succeeded while another did: `calendar_synced_at` null, stale.
- Synced 5 h 59 min ago (fresh) versus 6 h 1 min (stale).
- Agent token of a conversation without a unit (conversation B): no access to any unit.
- Tenant token (no conversation id): no access.
- Guest asks for another unit's price: only the conversation unit is quoted.
- Model sends `unitId` in the tool input: stripped by the schema, never used.
- Impossible date `2027-02-30` and a non-ISO date: refused before any database call.
- Month grid for a month starting on Sunday, February in a leap year, today being the last day of
  a month.

## Acceptance Criteria

- One new migration adds `unit_busy_ranges`, `check_availability`, `quote_stay`,
  `public_busy_days` and `public_calendar_synced_at` with the access rule and grants above; no
  applied migration is edited.
- pgTAP passes and covers `[)` boundaries (back-to-back stays allowed), overlap detection, quote
  totals in cents, each error code, isolation (agent token for unit A cannot query unit B; tenant
  B cannot query tenant A; tenant token without a conversation cannot query) and that
  `public_busy_days` returns only dates.
- The agent has `check_availability` and `get_quote` tools that take dates (and guests) only and
  read the unit from the conversation; the prompt contains the rules of the issue and a date table
  in the property's time zone.
- A stale calendar (older than 6 hours, or a never-succeeded feed while the unit has feeds) makes
  the tool tell the model to escalate, and the model's `escalate_to_host` call is honoured.
- After a quote the reply says the host will confirm; no dates are promised.
- A reply with tool calls still reserves and charges once (one `usage_event`).
- The groundedness judge treats availability and quote results as evidence.
- The guest unit page shows six months of busy days under the chat and "Calendar last updated
  <time>" when known, using only the anon key or the user's session.
- The offline eval suite has the seven new cases in an `availability` category, and the offline
  smoke test passes.
- Typecheck, lint, format, knip, unit tests and build pass for both apps; no em-dashes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of the new store methods, tools and page.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint, including the `@/` import rule in web.
- `yarn prettier --check .` - formatting of every changed file, the SQL and markdown included.
- `yarn knip` - no dead exports after moving the date helpers and adding the tools.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - Vitest unit tests, the offline eval smoke test and the page tests.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps build.
- `yarn turbo run build` - unfiltered build, because `supabase/` changed.
- `yarn supabase start` - the local stack (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, the five new ones included.

## Notes

- `property.timezone` already exists (required IANA name, required in the property form), so the
  issue's conditional `time_zone` column is not added; all "today" logic uses it.
- `public_calendar_synced_at` is an addition to the issue's list: `public_busy_days` must return
  dates only, so the page needs a separate function for the "Calendar last updated" line. It
  returns one timestamp and nothing else.
- Error codes come back in a `jsonb` result rather than as raised exceptions so the agent tool can
  turn them into a sentence without failing an Inngest step; an access denial is a real `42501`.
  `invalid_guests` (guests below 1 or null) is added next to the issue's four codes.
- The page computes "today" in UTC because `get_public_unit` does not return the property's time
  zone; the calendar may mark "past" a day early or late around midnight. The database functions
  always use the property's zone. A later change can add `timezone` to `get_public_unit`.
- M4 extends `private.unit_busy_ranges_raw` with `booking` rows (hold or confirmed); M3.3 adds
  seasonal prices inside `quote_stay`. Both keep the public signatures.
- `evals/baseline.json` has no `availability` row until the owner runs
  `yarn workspace guest-communication-agent eval --repeat 3 --update-baseline` (real model, costs
  money); `--check` skips rows missing on one side.
- No new dependency is needed (`zod`, `ai`, Intl and `range_agg` are already available).
- Commits: `feat(db): ...` for the migration and pgTAP, `feat(guest-communication-agent): ...` for
  the tools and evals, `feat(web): ...` for the page, or one unscoped commit for the
  multi-workspace change.
