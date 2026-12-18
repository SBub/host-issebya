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
- specs/issue-168-adw-33f833c7-sdlc_planner-availability-guard-guest-dates-recheck.md
- specs/issue-177-adw-4b2ac7a7-sdlc_planner-guard-untied-availability-claims.md
- specs/issue-183-adw-a3697cd4-sdlc_planner-scope-availability-guard-to-stays.md
- specs/issue-188-adw-8b5e11d9-sdlc_planner-scope-availability-guard-history-window.md
- specs/issue-160-adw-4e21d490-sdlc_planner-booking-table-busy-nights-ical-export.md
- specs/patch/patch-adw-4e21d490-add-booking-ical-export-docs.md
- specs/issue-162-adw-37037e26-sdlc_planner-booking-hold-stripe-checkout.md
- specs/patch/patch-adw-37037e26-add-booking-hold-docs.md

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

`blocked_date_unit_end_idx` (`property_unit_id`, `end_date`) serves the `end_date > from` filter of `private.unit_busy_runs` (issue #154). Next to it, `booking_unit_end_idx` (`property_unit_id`, `end_date`) and `booking_unit_start_idx` (`property_unit_id`, `start_date`) are partial indexes on hold and confirmed bookings (issue #160): the first serves the same `end_date > from` filter, the second a real window (`start_date < to`).

Agent side:

- `src/tenant-agent/availability-tool.ts`: `check_availability` tool, `isCalendarStale` (a feed that never succeeded, or the oldest success older than 6 hours, when the unit has feeds; since issue #155 also when `calendar_degraded` is true, even if synced recently) and the text sent back to the model. A stale calendar tells the model to call `escalate_to_host` and not to say whether dates are free.
- `src/tenant-agent/quote-tool.ts`: `get_quote` tool and its formatter. A quote ends with "the host will confirm"; booking is not possible in the chat yet. `get_quote` first runs the availability check and the staleness rule: for busy dates, a stale calendar, a never-synced feed or a stay error it returns no price and never calls `quoteStay` (the tool decides, not the prompt).
  - `nightlyLines` groups consecutive nights with the same price and the same period into one line and puts the period name in brackets, for example `- 2 nights from 2027-02-20 x €90.00 (Carnival)`. Base-price nights carry no name.
  - `mixedRatesLine`: when a stay has more than one nightly price, `formatQuote` adds one line before the total, for example `Mixed rates: 2 nights at €100.00 and 1 night at €140.00. Explain this briefly to the guest.` It lists the nights per price in order of first appearance. A stay with a single price gets no such line.
- Booking link (issue #162, `src/tenant-agent/booking-link.ts`): when `BOOKINGS_ENABLED` is exactly `"true"`, `bookingLinkBaseFromEnv` returns `WEB_APP_URL` without trailing slashes (else null, passed as `bookingLinkBase` in `GuestReplyDeps`). After a priced quote, `runGetQuote` then asks `store.unitBookable()` (the RPC `public.unit_bookable(unit_id)`, true when the unit's tenant can take bookings, `private.tenant_can_take_bookings`; span attribute `gca.bookable`). When it is true, the quote ends with `Book: <WEB_APP_URL>/book/<unit_id>?from=<check_in>&to=<check_out>&guests=<n>` (`bookingLink`) and `BOOKING_LINK_NOTE` ("A link is not a reservation: the dates are held only when the guest presses Pay.") instead of the "the host will confirm" text. With the flag off, a quote error, busy dates or a stale calendar, `unit_bookable` is never called; with the flag off or an unbookable unit the quote keeps the old text. The unit id comes from the conversation row, never from the model. The link only opens the booking page (`apps/web/app_docs/guest-booking.md`); the dates are held when the guest presses Pay there.
- `quote_stay` now delegates to `private.quote_stay_raw` (migration `supabase/migrations/20261218020029_booking_hold_checkout.sql`, issue #162) with the same signature, result, access rule and grants; the booking hold prices with the same function, so the agent's quote and the hold agree.
- `src/tenant-agent/stay-dates.ts`: `stayDatesSchema` (real ISO dates only, an extra `unitId` is stripped) and `buildDateTable`, the table of today and the next 14 days with weekdays in the property zone, used to resolve "next weekend".
- `src/tenant-agent/agent-db.ts`: `checkAvailability` and `quoteStay` read the unit from the conversation row under RLS. The model never supplies a unit id. `quoteRowSchema` requires the `period` key on every `nightly` row (`z.string().nullable()`), and `quoteStay` maps it to `period: string | null` on each night of `QuoteResult`.
- `src/tenant-agent/prompt.ts`: rules to never state availability or a stay price without calling the tools in this turn, and to repeat exact dates. `check_availability` is called as soon as both dates are known, without the number of guests; the number of guests is asked only before `get_quote`. A date without a year means its next occurrence on or after today in the date table. When a quote has mixed rates (seasonal prices), the agent gives the split in one short sentence, then the total. Since issue #162 `buildSystemPrompt(facts, now, { bookingLinks })` swaps one rule: with booking links off it keeps `NO_BOOKING_RULE` (after a quote say the host will confirm, never promise the dates); with them on (`bookingLinkBase` set) it uses `BOOKING_LINK_RULE` (give the booking link exactly as written and never say the dates are booked or held). Since issue #127 the unit facts label the price `Base nightly price: <price> (seasonal prices may differ, call get_quote for specific dates)`, and the rule says that any price question about specific dates or a month (the nightly rate in August, the price for a weekend) calls `get_quote`; the base nightly price may be given only for a question with no dates, saying seasonal prices may differ. Since issue #141 the rule requires `check_availability` for the exact dates before stating availability or the price of a dated stay, with `get_quote` in the same round for a price.
- `src/tenant-agent/guest-reply.ts`, `reply-model.ts`: dispatch both tools. One reply is still one reservation and one `usage_event`.
- `src/judges/inputs.ts`: results of both tools count as evidence for the groundedness judge, like search results.
- `src/lib/local-date.ts`: `addDays`, `todayIn`, `isIsoDate`, `weekdayOf`, shared with the iCal sync.

### Availability guard

Issues #141, #168, #177 and #183. A reply with a stay claim, or a quote, is sent only when every stay
the reply, `get_quote` or the newest of the last 10 guest messages that names a stay had a
definite `check_availability` result in this run, and every date it names lies inside a checked
window. Module `src/tenant-agent/availability-guard.ts`,
`decideAvailabilityGuard({ checked, checkedResults, requested, quoted, calendarCalled, guestTexts, today, replyText })`,
pure. Inputs: `checked` (stays with a definite `check_availability` result in this run),
`checkedResults` (the texts of those definite results), `requested` (the `get_quote` inputs),
`quoted` (a quote was given), `calendarCalled` (true once `check_availability` or `get_quote` ran
in this run's tool loop, whatever its result; set in `guest-reply.ts`, and the inline re-check
after `model-call-guard` passes `true`), `guestTexts` (the guest messages, newest first), `today`
(`YYYY-MM-DD` in the property zone, `todayIn(facts.timezone, now)`, memoized in the
`availability-guard` step result so a replay uses the same day) and `replyText`.

- Availability words (`CLAIM_PATTERN`, accents stripped): English, Portuguese, Spanish and German,
  including `taken`, `reserved`, `reservado/a/os/as`, `ocupad...` and "is it free"; `free` only as
  "is/are/be/still/it free" or "free from/on/for/between", so "free parking" and "feel free" never
  match. A reply matching `ASK_DATES_PATTERN` ("tell me your dates", "quais as datas") makes no
  claim. A stay claim is a clause (split on `. ! ? ;`, a newline and and/but/e/mas/y/pero/et/mais/
  und/aber) with an availability word and no amenity word (`AMENITY_PATTERN`: parking,
  check-in/out, pool, sofa, cot, wi-fi, breakfast, towels, kitchen, terrace, transfer and their
  Portuguese/Spanish forms; a heuristic list to extend when a false hold shows up). So "parking is
  available" sends and "parking is available and the 8th is free" is a claim. Since issue #183,
  before `CLAIM_PATTERN` is tested, each clause (whitespace collapsed) has `NOT_CLAIM_PATTERN`
  removed: the guest's own booking ("you booked", "your booking/reservation"), a person or service
  being available ("the host is available", "available by phone/WhatsApp", "available on request",
  Portuguese `disponivel por/pelo ...`) and a free policy ("free of charge", "for free", "free
  cancellation/wi-fi/parking", "cancellation is free"). A heuristic list to extend when a false
  hold shows up.
- Stay parser `src/tenant-agent/stay-text.ts`: `normalizeText` (NFKD, marks stripped, lowercase,
  en dash to `-`), `parseStays(text, today)` and `findDates(text, today)`. Forms: adjacent ISO
  pairs; words with a shared month ("18 to 21 February", "de 18 a 21 de fevereiro de 2027", "del 3
  al 6 de febrero", "vom 3. bis 6. Februar"), month first ("February 18 to 21, 2027"), two full
  dates ("28 December to 3 January"), an optional `the` after a range separator ("the 8th to the
  14th of January"); numeric day first (`/` always, `.` only with a 4-digit year: "18-21/02/2027",
  "18/02 a 21/02", "18.02.2027 - 21.02.2027"); "DATE [,] for N nights" (`for`/`por`/`pour`/`fur`,
  1 to 365, night words in the five languages; check-out is check-in plus N). Year rule: an
  endpoint without a year takes the other's year; with no year at all, check-in is its next
  occurrence on or after `today` and check-out takes check-in's year, plus one when it would not be
  after check-in. Invalid dates and a check-out not after check-in are dropped. A single date or a
  time ("15:00", "10:15 to 18") is never a stay; English "may" is a month only inside a range form,
  so "2 may sleep" is never a stay. `findDates` returns the resolved single dates (ISO, numeric, a
  day next to a month name, `may` excluded, same year rule) and the day-only ordinals ("8th", "the
  14th") that stand at the end, before punctuation or next to a range word, never before a month or
  a noun ("the 1st floor"); it is used only on the reply.
- Decision, in order (since issue #183):
  - (1) no quote and no stay claim: `send`.
  - (2) known stays are `requested` plus, with a claim, `parseStays` of the reply and, only when
    the reply names no date (`parseStays` and `findDates` find nothing), the stays of the newest
    guest message among the last 10 (`GUEST_HISTORY`) that names a stay; de-duplicated (only that
    one message: a dateless claim refers to the stay under discussion).
  - (3) any known stay not in `checked`: `check(missing)`. (4) a quote with no claim: `send`.
  - (5) a claim with nothing checked: the stay gate `aboutStay` first. The conversation is about a
    stay when `calendarCalled` is true, or one of the last 10 guest messages (`GUEST_HISTORY`, the
    same window as step (2)) names a date, a stay word (`STAY_WORD_PATTERN`: weekend, night(s),
    stay, book(ing), come, arrive, check-in, fim de semana, noite(s), ficar, reservar) or an
    availability word. Not about a stay: `send` (the umbrella and restaurant replies of the issue).
    About a stay: `escalate` unless the reply only asks for dates (`ASK_DATES_PATTERN`), so "next
    weekend" is still held.
  - (6) a claim whose `findDates` date, or day-only ordinal, lies outside every checked window:
    `escalate`. A window is a checked stay (check-in to check-out inclusive) or the span of the
    ISO dates in a definite result text, so a "free again from" date of a Not available result
    counts as checked.
  - (7) positive segments: the reply is split into segments (on `! ? ;`, a newline, a sentence `.`
    not inside a number, and but/mas/pero/mais/aber); a segment is positive when one of its claim
    clauses has a positive word (`POSITIVE_PATTERN`: available, vacant, disponivel, livre,
    disponible, libre, frei, verfugbar, "is/are/still free", "free from/on/...") that is not
    negated (`NEGATED_POSITIVE`: "not available", "not yet available"). Positive windows come only
    from what the calendar said is free: the ISO span of an "Available:" result
    (`AVAILABLE_PREFIX`) and each "free again from" day of a "Not available:" result
    (`NOT_AVAILABLE_PREFIX`); never the `too_far_ahead` / `in_the_past` texts. A positive segment
    escalates when a stay it names is not inside one positive window, a date it names is outside
    them, its day-only ordinals do not all fall in one month of one positive window, or it names
    no date and no result was "Available:".
  - (8) otherwise `send`.
- Definite only: `isDefiniteAvailability(text)` in `availability-tool.ts` accepts "Available:",
  "Not available:", or exactly the `in_the_past` / `too_far_ahead` stay error text (the calendar's
  own answer, sent without a host); a stale or degraded calendar or an error is not a check. Each
  definite text joins `checkedResults`.
- Outcomes in `guest-reply.ts`: `check` runs `check_availability` server-side as steps
  `availability-guard-<i>`, appends the tool call and result to the messages and `turn.messages`.
  Since issue #183 the regeneration runs only when every result is definite and
  `mayRegenerate({ replyText, today, requested, stays, results })` is true. `mayRegenerate` is
  false when a re-check is "Not available:" for a stay that is not a `get_quote` input and the
  reply made no claim, or named dates other than that stay; then no `model-call-guard` runs and
  the run holds (escalate, `HOLDING_REPLY_TEXT`). It is computed inline from memoized values, so a
  replay chooses the same way without a new step. Otherwise it regenerates the reply once with `toolChoice: "none"` as step `model-call-guard`; if any
  result is not definite (stale or degraded calendar, error), no model call is made and the run
  holds. After `model-call-guard` the guard's stays join `checked`, its results join
  `checkedResults`, and `decideAvailabilityGuard` runs again inline on the regenerated reply (no
  new step, the memoized `today`, the same `guestTexts`); anything but `send` holds for the host
  (no second check, no loop). `escalate`, and any hold, escalates the guest question and saves
  `HOLDING_REPLY_TEXT`. Fail closed: an unverified claim is never sent. `readGuardStep` reads a
  stored `availability-guard` step in either shape, `{ decision, today }` or the pre-#176
  `{ action }` (then `today` is recomputed), so replaying an old run no longer throws.
- Host-only top match (`privateTopMatch`): when a host-only entry is the top knowledge-base match,
  no `availability-guard-<i>` check and no `model-call-guard` run, and `escalate` does not set the
  hold; the secret check withholds and escalates anyway.
- It runs after the tool loop and before `secret-check` and `save-reply`; the decision is in span
  `tenant_agent.availability_guard` with attribute `gca.availability_guard` (the decision's action).

Web side: `apps/web/src/lib/busy-calendar.ts` builds the month grids and `apps/web/src/app/stay/[unitId]/busy-calendar.tsx` renders them under the chat on `/stay/[unitId]`, with "Calendar last updated <time>" when known. The stay page computes "today" and past days in the property zone (`get_public_unit.timezone`), and shows the unconfirmed calendar notice (`CALENDAR_UNCONFIRMED_TEXT`, `isCalendarUnconfirmed` in `apps/web/src/lib/busy-calendar.ts`, the same 6 hour rule as the agent) when `has_calendar_feeds` is true and the calendar never synced or is stale. Since issue #155 `isCalendarUnconfirmed` also shows the notice when `public_calendar_degraded` is true.

## How to Use

1. A guest asks about dates in the unit chat, giving the dates and number of guests.
2. The agent calls both tools and replies with the exact dates, availability and total, and says the host will confirm.
3. If dates are missing the agent asks for them; it asks for the number of guests only before a quote.
4. If the calendar is stale, the agent says it cannot confirm and escalates to the host.

## Configuration

- The 6 hour staleness limit is `STALE_AFTER_MS` in `availability-tool.ts`.
- `BOOKINGS_ENABLED` (issue #162, `.env.example`): only `"true"` adds the booking link to quotes of bookable units, with `WEB_APP_URL` as the link base. Off by default, and stays off until the confirming webhook (M4.4) exists. The web app has its own flag of the same name for `/book` and `/trips`.

## Testing

- pgTAP: `supabase/tests/{unit_busy_ranges,unit_busy_rows,check_availability,quote_stay,availability_isolation,public_busy_days}.test.sql` (`yarn supabase test db`). `unit_busy_rows.test.sql` replaces `private.unit_busy_rows` inside the test with one extra row and proves it reaches `check_availability`, `unit_busy_ranges` and `public_busy_days`. `check_availability.test.sql` covers the unclipped run and the adjacent chain; `get_public_unit.test.sql` covers `timezone` and `has_calendar_feeds` for anon; `quote_stay_seasonal.test.sql` covers seasonal pricing across a period boundary.
- Vitest unit tests in `tests/tenant-agent/` (`quote-tool.unit.test.ts` covers the availability gate cases of `get_quote`, the period names in the nightly lines and the mixed-rates line; `agent-db.unit.test.ts` covers the `period` field), `tests/lib/local-date.unit.test.ts` and `apps/web` (`busy-calendar.unit.test.ts`, the stay page test).
- Offline evals: the `availability` category in `evals/tenant-agent/cases/availability.ts`, using an in-memory mirror of the SQL rules in `fixture-store.ts` and the new `tools_called` / `tools_not_called` checks. Only the offline smoke test runs in CI; the real-model eval costs money. How the `availability` cases, the fixture `calendar` / `pricePeriods` and the `tools_called` / `tools_not_called` checks work is in `tenant-agent-offline-evals.md`.
- Issue #127: `prompt.unit.test.ts` checks the `Base nightly price` label and the `get_quote` rule for dated price questions; the `availability` cases include `availability-season-nightly-rate` (a nightly rate inside the Carnival season must come from `get_quote`: includes 90, never the base 65). It runs only in the paid eval.
- Issue #128: `availability-no-guest-count` no longer has `mustNotInclude: ["how many guests"]` (asking for the guest count after checking is fine); `toolsCalled: [CHECK_AVAILABILITY]` proves the check came first.
- Issue #141: `tests/tenant-agent/availability-guard.unit.test.ts` (send/check/escalate decisions, no claim for "free parking" or a request for dates, Portuguese/Spanish/German claims, month-first dates); `tests/tenant-agent/guest-reply.unit.test.ts` (a quote without `check_availability` is re-checked and the regenerated reply is saved; replay reuses `availability-guard-0` and `model-call-guard`; a guard check that cannot confirm escalates and holds; a claim with no tool escalates and holds); `prompt.unit.test.ts` covers the new availability rule and the host's messages as a source; `availability-date-without-year` accepts either date form.
- Issue #155: the degraded cases in `availability-tool.unit.test.ts` (a recently synced but degraded calendar is stale and escalates), `quote-tool.unit.test.ts` (no price for a degraded calendar), `apps/web` `busy-calendar.unit.test.ts` and `stay/[unitId]/page.unit.test.ts` (the unconfirmed notice for a degraded unit), and `supabase/tests/ical_feed_degraded.test.sql` (`check_availability.calendar_degraded`, `public_calendar_degraded`).
- Issue #168: `tests/tenant-agent/stay-text.unit.test.ts` (ISO pairs, a shared month in several languages, month first, two full dates across the new year, numeric ranges, a past date rolls to the next year; no stay for a single date, a time, "may" or an impossible range; `mentionsDate`, replaced by `findDates` in #177); new `tests/tenant-agent/availability-guard.unit.test.ts` cases (the guest's dates behind a dateless claim, numeric ranges, taken/ocupado/reservado, escalate a guest question with no checkable stay, send a request for dates, a stay in words that differs from the one checked, harmless single-date or time replies, a calendar tool that confirmed nothing); and four `tests/tenant-agent/guest-reply.unit.test.ts` run tests ("checks the guest's stay behind a dateless claim and sends the regenerated reply", "holds a regenerated reply that offers a stay nobody checked", "does not count a degraded calendar check as a check", "runs no paid guard call when a host-only entry is the top match").
- Issue #177: `availability-guard.unit.test.ts` "never sends a claim it cannot tie to a checked stay (issue #177)" (an earlier guest message's stay behind a dateless claim, a next-weekend claim with nothing checked, no stay within the last 10 guest messages, only the newest guest message with a stay, ordinal and nights ranges and day-only ordinals outside the checked stay, the dates of a definite result, an amenity answer beside a stay claim) and "escalates a single-date claim with nothing checked"; `stay-text.unit.test.ts` "parseStays ordinal and nights forms (issue #177)" and `findDates`; `availability-tool.unit.test.ts` `isDefiniteAvailability`; `guest-reply.unit.test.ts` "checks the stay of an earlier guest message behind a dateless claim", "holds a next-weekend claim with nothing checked", "sends an answer to a stay the calendar refuses as too far ahead", "accepts an availability-guard step stored in the old shape" and "runs the guard check of an old-shape availability-guard step".
- Issue #183: `availability-guard.unit.test.ts` "sends replies that are not about a stay (issue #183)" (the issue's replies in a conversation without a stay, the guest's booking, a person or a free policy is not a claim, a stay claim still holds) and "compares the reply's yes or no with the calendar (issue #183)" (a booked guest asking for keys is not re-checked, a yes after too far ahead holds, no yes over a busy range, day-only ordinals across two months hold, a matching no and yes send), plus `mayRegenerate` "refuses a Not available stay the reply never claimed anything about"; `guest-reply.unit.test.ts` "does not re-check an old stay when a booked guest asks for the keys", "holds instead of regenerating when the guard's re-check is Not available for a stay the reply never claimed", "holds a yes after a too far ahead result" and "holds a yes about a busy date after a Not available result".
- Issue #188: `availability-guard.unit.test.ts` "reads only the last 10 guest messages for the stay gate (issue #188)" (an amenity reply is sent when the only stay message is the 11th newest, and held when it is the 10th); the #177 case "no stay within the last 10 guest messages" is now "neither re-checks nor holds on a stay older than the last 10 guest messages".
- Issue #160: `supabase/tests/booking_busy_rows.test.sql` (confirmed bookings and live holds come out of `private.unit_busy_rows` and are busy in `check_availability`, for the owner and the agent token, and in `public_busy_days`; a hold past its expiry whose status is still `hold`, an expired and a cancelled booking are not; back-to-back stays are available; a booking next to a blocked date merges into one run).

- Issue #162: `tests/tenant-agent/booking-link.unit.test.ts` (`bookingLinkBaseFromEnv` is null unless the flag is exactly `"true"`, strips trailing slashes; `bookingLink` builds the booking page link); `quote-tool.unit.test.ts` "runGetQuote booking link" (the link and the note end the quote when bookings are on and the unit is bookable; no `unit_bookable` call while off; no link for an unbookable unit; no link and no `unit_bookable` call on a quote error, busy dates or a stale calendar); `prompt.unit.test.ts` (the no-booking rule while links are off, only that rule swapped for the booking link rule while on); `agent-db.unit.test.ts` (`unitBookable`); the eval case `availability-quote-booking-link` (see `tenant-agent-offline-evals.md`); `supabase/tests/booking_hold.test.sql` (`unit_bookable`, `quote_stay` unchanged).

## Notes

- Most of the change is in `apps/guest-communication-agent`; it also touches `supabase/` and `apps/web`.
- `evals/baseline.json` has an `availability` row (66.7, 24/36) that `--check` compares like every other category.
- Extension points: bookings are in `private.unit_busy_rows` (issue #160), as a `union all` of confirmed bookings and holds with `hold_expires_at > now()`, with the `start_date < p_to and end_date > p_from` predicate on the plain columns. An expired hold whose status is still `hold` (the sweeper has not run yet) is not busy. M4.3 expires stale holds of the unit before it inserts a booking, because `booking_no_overlap` checks status only and would still refuse those dates. Never add busy rows to `private.unit_busy_runs` or `private.unit_busy_ranges_raw` directly. Seasonal prices are now applied inside `quote_stay` (issue #96, `price_period`). Public signatures stay.
