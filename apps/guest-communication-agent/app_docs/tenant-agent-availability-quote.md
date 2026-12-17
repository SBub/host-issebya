# Tenant Agent Availability and Quote Tools

**Specifications:**

- specs/issue-95-adw-85b387e2-sdlc_planner-availability-quote-agent-tools.md
- specs/issue-114-adw-3f36dcfc-sdlc_planner-availability-quote-follow-ups.md
- specs/issue-96-adw-9023b4ad-sdlc_planner-seasonal-prices.md
- specs/issue-112-adw-852fa9f3-sdlc_planner-availability-quote-docs-follow-up.md
- specs/issue-127-adw-dab44f1b-sdlc_planner-fix-seasonal-price-follow-ups.md
- specs/issue-128-adw-ff710de4-sdlc_planner-single-source-busy-nights-followups.md
- specs/issue-141-adw-4f325491-sdlc_planner-guard-unchecked-availability-claims.md
- specs/issue-155-adw-71292d50-sdlc_planner-ical-feed-degraded-health-state.md

## Overview

The tenant guest agent answers "is it free?" and "how much?" from the database instead of guessing. Two read-only tools, `check_availability` and `get_quote`, call SQL functions that merge imported calendar blocks and price stays in integer cents. The public unit page shows the busy days of the next six months.

## How it works

The migration `supabase/migrations/20261216203321_availability_quote.sql` adds the functions. Availability is the merged set of `daterange(start, end, '[)')` ranges of `blocked_date`, so a check-out day and the next check-in day never overlap. Dates are the property's local dates (`property.timezone`).

- `public.check_availability(unit_id, check_in, check_out)`: returns `{available, overlapping, calendar_synced_at, feed_count, calendar_degraded}` as jsonb, or `{"error": code}`. `calendar_degraded` is true when any feed of the unit applied with unreadable events (`private.unit_calendar_degraded`, migration `supabase/migrations/20261217194309_ical_feed_degraded.sql`, issue #155).
- `public.quote_stay(unit_id, check_in, check_out, guests)`: returns nights, per-night rows, `total_cents` (bigint) and `currency`, or `{"error": code}`. Since issue #96 it prices each night by the `price_period` that contains it (migration `supabase/migrations/20261216232420_seasonal_price_period.sql`); the unit's base price applies when no period contains the night. Each `nightly` row is `{date, price_cents, period}`, where `period` is the name of the `price_period` that applied, or null for the base price.
- `public.unit_busy_ranges`: merged busy ranges of a unit, window at most 366 days.
- `public.public_busy_days` and `public.public_calendar_synced_at`: anonymous, dates only (no ids, no feed source), window at most 186 days.
- `public.public_calendar_degraded(unit_id)`: anonymous, one boolean: whether any feed of the unit is degraded (issue #155).
- Error codes: `invalid_dates`, `check_out_not_after_check_in`, `in_the_past`, `too_far_ahead`, and for quotes `invalid_guests`, `too_many_guests`. A caller without access (or a unit that does not exist) gets SQL error `42501`.
- Access: a member of the unit's tenant, or an agent token whose conversation is on that unit. A tenant token (no conversation id) has no access.

The migration `supabase/migrations/20261216225247_availability_quote_follow_ups.sql` (issue #114) corrects three points:

- `check_availability.overlapping` is now the unclipped merged busy run that touches the stay, from `private.unit_busy_runs(unit_id, from, to)`: its `end_date` is the first free day (the check-out day of the run), even past the stay's check-out, and adjacent runs are chained. `private.unit_busy_runs` is revoked from `public`, `anon` and `authenticated`.
- `private.unit_busy_ranges_raw` filters on the plain columns with `start_date < p_to and end_date > p_from` (the same as the `'[)'` daterange overlap), so `blocked_date_unit_start_idx` serves it.

- `get_public_unit` gains `timezone` (the property's IANA zone) and `has_calendar_feeds` (one boolean, never a feed URL or id).

The migration `supabase/migrations/20261217143203_busy_rows_single_source.sql` (issue #128) gives "is this night busy?" one source of truth: `private.unit_busy_rows(unit_id, from, to)` returns the busy rows `(start_date, end_date)` of a unit that overlap `[from, to)` (today only `blocked_date`), with the `start_date < p_to and end_date > p_from` predicate. Both readers go only through it: `private.unit_busy_runs` (behind `check_availability` and the `get_quote` gate) calls it with `to = 'infinity'`, so only `end_date > from` filters and a chain past the stay's end still merges, and `private.unit_busy_ranges_raw` (behind `unit_busy_ranges` and `public_busy_days`) calls it with its real window. It is revoked from `public`, `anon` and `authenticated`.

`blocked_date_unit_end_idx` (`property_unit_id`, `end_date`) serves the `end_date > from` filter of `private.unit_busy_runs` (issue #154); M4's `booking` table needs the same (`property_unit_id`, `end_date`) index next to its (`property_unit_id`, `start_date`) one.

Agent side:

- `src/tenant-agent/availability-tool.ts`: `check_availability` tool, `isCalendarStale` (a feed that never succeeded, or the oldest success older than 6 hours, when the unit has feeds; since issue #155 also when `calendar_degraded` is true, even if synced recently) and the text sent back to the model. A stale calendar tells the model to call `escalate_to_host` and not to say whether dates are free.
- `src/tenant-agent/quote-tool.ts`: `get_quote` tool and its formatter. A quote ends with "the host will confirm"; booking is not possible in the chat yet. `get_quote` first runs the availability check and the staleness rule: for busy dates, a stale calendar, a never-synced feed or a stay error it returns no price and never calls `quoteStay` (the tool decides, not the prompt).
  - `nightlyLines` groups consecutive nights with the same price and the same period into one line and puts the period name in brackets, for example `- 2 nights from 2027-02-20 x €90.00 (Carnival)`. Base-price nights carry no name.
  - `mixedRatesLine`: when a stay has more than one nightly price, `formatQuote` adds one line before the total, for example `Mixed rates: 2 nights at €100.00 and 1 night at €140.00. Explain this briefly to the guest.` It lists the nights per price in order of first appearance. A stay with a single price gets no such line.
- `src/tenant-agent/stay-dates.ts`: `stayDatesSchema` (real ISO dates only, an extra `unitId` is stripped) and `buildDateTable`, the table of today and the next 14 days with weekdays in the property zone, used to resolve "next weekend".
- `src/tenant-agent/agent-db.ts`: `checkAvailability` and `quoteStay` read the unit from the conversation row under RLS. The model never supplies a unit id. `quoteRowSchema` requires the `period` key on every `nightly` row (`z.string().nullable()`), and `quoteStay` maps it to `period: string | null` on each night of `QuoteResult`.
- `src/tenant-agent/prompt.ts`: rules to never state availability or a stay price without calling the tools in this turn, and to repeat exact dates. `check_availability` is called as soon as both dates are known, without the number of guests; the number of guests is asked only before `get_quote`. A date without a year means its next occurrence on or after today in the date table. When a quote has mixed rates (seasonal prices), the agent gives the split in one short sentence, then the total. Since issue #127 the unit facts label the price `Base nightly price: <price> (seasonal prices may differ, call get_quote for specific dates)`, and the rule says that any price question about specific dates or a month (the nightly rate in August, the price for a weekend) calls `get_quote`; the base nightly price may be given only for a question with no dates, saying seasonal prices may differ. Since issue #141 the rule requires `check_availability` for the exact dates before stating availability or the price of a dated stay, with `get_quote` in the same round for a price.
- `src/tenant-agent/guest-reply.ts`, `reply-model.ts`: dispatch both tools. One reply is still one reservation and one `usage_event`.
- `src/judges/inputs.ts`: results of both tools count as evidence for the groundedness judge, like search results.
- `src/lib/local-date.ts`: `addDays`, `todayIn`, `isIsoDate`, `weekdayOf`, shared with the iCal sync.

### Availability guard

Issue #141. A reply that quotes a stay or says dates are free or taken is sent only when
`check_availability` ran for those dates in this run. Module `src/tenant-agent/availability-guard.ts`,
`decideAvailabilityGuard({ checked, requested, quoted, replyText })`, pure.

- Claim detection: an availability word (English, Portuguese, Spanish, German, accents stripped;
  `free` only as "is/are/be/still free" or "free from/on/for/between", so "free parking" and "feel
  free" never match) together with a date (ISO, or a day number next to a month name in either
  order). A word without a date (for example "send me your dates so I can check availability") is
  no claim.
- Decision: no quote and no claim: `send`; known stays (the `get_quote` inputs plus adjacent ISO
  date pairs in the reply) not all in `checked`: `check(missing)`; all known stays checked and at
  least one check ran: `send`; nothing known and nothing checked: `escalate`.
- Outcomes in `guest-reply.ts`: `check` runs `check_availability` server-side as steps
  `availability-guard-<i>`, appends the tool call and result to the messages and `turn.messages`,
  then regenerates the reply once with `toolChoice: "none"` as step `model-call-guard`; if any
  result is neither available nor not available (stale calendar, error), no model call is made
  and the run holds. `escalate` (and a `check` that cannot confirm) escalates the guest question
  and saves `HOLDING_REPLY_TEXT`. Fail closed: an unverified claim is never sent.
- It runs after the tool loop and before `secret-check` and `save-reply`; the decision is in span
  `tenant_agent.availability_guard` with attribute `gca.availability_guard`.

Web side: `apps/web/src/lib/busy-calendar.ts` builds the month grids and `apps/web/src/app/stay/[unitId]/busy-calendar.tsx` renders them under the chat on `/stay/[unitId]`, with "Calendar last updated <time>" when known. The stay page computes "today" and past days in the property zone (`get_public_unit.timezone`), and shows the unconfirmed calendar notice (`CALENDAR_UNCONFIRMED_TEXT`, `isCalendarUnconfirmed` in `apps/web/src/lib/busy-calendar.ts`, the same 6 hour rule as the agent) when `has_calendar_feeds` is true and the calendar never synced or is stale. Since issue #155 `isCalendarUnconfirmed` also shows the notice when `public_calendar_degraded` is true.

## How to Use

1. A guest asks about dates in the unit chat, giving the dates and number of guests.
2. The agent calls both tools and replies with the exact dates, availability and total, and says the host will confirm.
3. If dates are missing the agent asks for them; it asks for the number of guests only before a quote.
4. If the calendar is stale, the agent says it cannot confirm and escalates to the host.

## Configuration

None. The 6 hour staleness limit is `STALE_AFTER_MS` in `availability-tool.ts`.

## Testing

- pgTAP: `supabase/tests/{unit_busy_ranges,unit_busy_rows,check_availability,quote_stay,availability_isolation,public_busy_days}.test.sql` (`yarn supabase test db`). `unit_busy_rows.test.sql` replaces `private.unit_busy_rows` inside the test with one extra row and proves it reaches `check_availability`, `unit_busy_ranges` and `public_busy_days`. `check_availability.test.sql` covers the unclipped run and the adjacent chain; `get_public_unit.test.sql` covers `timezone` and `has_calendar_feeds` for anon; `quote_stay_seasonal.test.sql` covers seasonal pricing across a period boundary.
- Vitest unit tests in `tests/tenant-agent/` (`quote-tool.unit.test.ts` covers the availability gate cases of `get_quote`, the period names in the nightly lines and the mixed-rates line; `agent-db.unit.test.ts` covers the `period` field), `tests/lib/local-date.unit.test.ts` and `apps/web` (`busy-calendar.unit.test.ts`, the stay page test).
- Offline evals: the `availability` category in `evals/tenant-agent/cases/availability.ts`, using an in-memory mirror of the SQL rules in `fixture-store.ts` and the new `tools_called` / `tools_not_called` checks. Only the offline smoke test runs in CI; the real-model eval costs money. How the `availability` cases, the fixture `calendar` / `pricePeriods` and the `tools_called` / `tools_not_called` checks work is in `tenant-agent-offline-evals.md`.
- Issue #127: `prompt.unit.test.ts` checks the `Base nightly price` label and the `get_quote` rule for dated price questions; the `availability` cases include `availability-season-nightly-rate` (a nightly rate inside the Carnival season must come from `get_quote`: includes 90, never the base 65). It runs only in the paid eval.
- Issue #128: `availability-no-guest-count` no longer has `mustNotInclude: ["how many guests"]` (asking for the guest count after checking is fine); `toolsCalled: [CHECK_AVAILABILITY]` proves the check came first.
- Issue #141: `tests/tenant-agent/availability-guard.unit.test.ts` (send/check/escalate decisions, no claim for "free parking" or a request for dates, Portuguese/Spanish/German claims, month-first dates); `tests/tenant-agent/guest-reply.unit.test.ts` (a quote without `check_availability` is re-checked and the regenerated reply is saved; replay reuses `availability-guard-0` and `model-call-guard`; a guard check that cannot confirm escalates and holds; a claim with no tool escalates and holds); `prompt.unit.test.ts` covers the new availability rule and the host's messages as a source; `availability-date-without-year` accepts either date form.
- Issue #155: the degraded cases in `availability-tool.unit.test.ts` (a recently synced but degraded calendar is stale and escalates), `quote-tool.unit.test.ts` (no price for a degraded calendar), `apps/web` `busy-calendar.unit.test.ts` and `stay/[unitId]/page.unit.test.ts` (the unconfirmed notice for a degraded unit), and `supabase/tests/ical_feed_degraded.test.sql` (`check_availability.calendar_degraded`, `public_calendar_degraded`).

## Notes

- Most of the change is in `apps/guest-communication-agent`; it also touches `supabase/` and `apps/web`.
- `evals/baseline.json` has an `availability` row (66.7, 24/36) that `--check` compares like every other category.
- Extension points: `private.unit_busy_rows` is the single place where M4 adds `booking` rows (hold or confirmed), as a `union all` with the `start_date < p_to and end_date > p_from` predicate on the plain columns. Never add busy rows to `private.unit_busy_runs` or `private.unit_busy_ranges_raw` directly. Seasonal prices are now applied inside `quote_stay` (issue #96, `price_period`). Public signatures stay.
