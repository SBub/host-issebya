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
- specs/issue-189-adw-99fa1fdd-sdlc_planner-structured-availability-claims.md
- specs/patch/patch-adw-99fa1fdd-update-structured-claims-docs.md
- specs/issue-160-adw-4e21d490-sdlc_planner-booking-table-busy-nights-ical-export.md
- specs/patch/patch-adw-4e21d490-add-booking-ical-export-docs.md
- specs/issue-162-adw-37037e26-sdlc_planner-booking-hold-stripe-checkout.md
- specs/patch/patch-adw-37037e26-add-booking-hold-docs.md
- specs/issue-197-adw-bef39617-sdlc_planner-booking-db-switch-hold-cap.md
- specs/patch/patch-adw-bef39617-booking-switch-hold-cap-docs.md
- specs/issue-215-adw-d0df52a4-sdlc_planner-availability-guard-follow-ups.md
- specs/patch/patch-adw-d0df52a4-document-availability-guard-follow-ups.md
- specs/issue-228-adw-ae55bcf9-sdlc_planner-guard-claim-matching-require-parameters.md
- specs/patch/patch-adw-ae55bcf9-document-guard-claim-matching.md
- specs/issue-230-adw-3edc38e5-sdlc_planner-guard-claims-from-run-results.md
- specs/issue-232-adw-52f8b0f3-sdlc_planner-allow-system-message-claims-reminder.md
- specs/patch/patch-adw-3edc38e5-document-guard-claims-from-run-results.md
- specs/issue-233-adw-3632de91-sdlc_planner-guard-reminder-results-mismatch-regeneration.md
- specs/issue-236-adw-1592d581-sdlc_planner-keep-guest-own-stay-exemption.md
- specs/issue-238-adw-794238b4-sdlc_planner-exempt-own-stay-unchecked-claims.md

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
- Booking link (issue #162, `src/tenant-agent/booking-link.ts`): when `BOOKINGS_ENABLED` is exactly `"true"`, `bookingLinkBaseFromEnv` returns `WEB_APP_URL` without trailing slashes (else null, passed as `bookingLinkBase` in `GuestReplyDeps`). After a priced quote, `runGetQuote` then asks `store.unitBookable()` (the RPC `public.unit_bookable(unit_id)`, true when the unit's tenant can take bookings, `private.tenant_can_take_bookings`; span attribute `gca.bookable`). When it is true, the quote ends with `Book: <WEB_APP_URL>/book/<unit_id>?from=<check_in>&to=<check_out>&guests=<n>` (`bookingLink`) and `BOOKING_LINK_NOTE` ("A link is not a reservation: the dates are held only when the guest presses Pay.") instead of the "the host will confirm" text. With the flag off, a quote error, busy dates or a stale calendar, `unit_bookable` is never called; with the flag off or an unbookable unit the quote keeps the old text. Since issue #197 `unit_bookable` is also false while the database switch `platform_setting.bookings_enabled` is off. When the unit is bookable, `runGetQuote` then calls `store.bookingHorizon()` (the RPC `public.unit_booking_horizon(unit_id)`, span attribute `gca.booking_horizon`): a `checkOut` on or before the horizon gets the link; after it there is no link and the quote ends with `BOOKING_HORIZON_TEXT` ("Online booking opens 90 days ahead, so there is no booking link for these dates. Tell the guest they can book online closer to the stay or ask the host.") then `NOT_A_BOOKING_TEXT`. `bookingHorizon` is never called when the unit is not bookable or the flag is off. The unit id comes from the conversation row, never from the model. The link only opens the booking page (`apps/web/app_docs/guest-booking.md`); the dates are held when the guest presses Pay there.
- `quote_stay` now delegates to `private.quote_stay_raw` (migration `supabase/migrations/20261218020029_booking_hold_checkout.sql`, issue #162) with the same signature, result, access rule and grants; the booking hold prices with the same function, so the agent's quote and the hold agree.
- `src/tenant-agent/stay-dates.ts`: `stayDatesSchema` (real ISO dates only, an extra `unitId` is stripped) and `buildDateTable`, the table of today and the next 14 days with weekdays in the property zone, used to resolve "next weekend".
- `src/tenant-agent/agent-db.ts`: `checkAvailability` and `quoteStay` read the unit from the conversation row under RLS. The model never supplies a unit id. `quoteRowSchema` requires the `period` key on every `nightly` row (`z.string().nullable()`), and `quoteStay` maps it to `period: string | null` on each night of `QuoteResult`.
- `src/tenant-agent/prompt.ts`: rules to never state availability or a stay price without calling the tools in this turn, and to repeat exact dates. `check_availability` is called as soon as both dates are known, without the number of guests; the number of guests is asked only before `get_quote`. A date without a year means its next occurrence on or after today in the date table. When a quote has mixed rates (seasonal prices), the agent gives the split in one short sentence, then the total. Since issue #162 `buildSystemPrompt(facts, now, { bookingLinks })` swaps one rule: with booking links off it keeps `NO_BOOKING_RULE` (after a quote say the host will confirm, never promise the dates); with them on (`bookingLinkBase` set) it uses `BOOKING_LINK_RULE` (give the booking link exactly as written and never say the dates are booked or held). Since issue #127 the unit facts label the price `Base nightly price: <price> (seasonal prices may differ, call get_quote for specific dates)`, and the rule says that any price question about specific dates or a month (the nightly rate in August, the price for a weekend) calls `get_quote`; the base nightly price may be given only for a question with no dates, saying seasonal prices may differ. Since issue #141 the rule requires `check_availability` for the exact dates before stating availability or the price of a dated stay, with `get_quote` in the same round for a price.
- `src/tenant-agent/guest-reply.ts`, `reply-model.ts`: dispatch both tools. One reply is still one reservation and one `usage_event`.
- `src/judges/inputs.ts`: results of both tools count as evidence for the groundedness judge, like search results.
- `src/lib/local-date.ts`: `addDays`, `todayIn`, `isIsoDate`, `weekdayOf`, shared with the iCal sync.

### Availability guard

Issues #141, #168, #177, #183, #188, #189, #215, #228 and #230. Since #189 the guard reads the final reply's
structured claims, not its prose. A reply with an availability claim, or a quote, is sent only when
every claimed or quoted stay had a definite `check_availability` result for exactly the same dates
in this run, and the result agrees with the claim. Module `src/tenant-agent/availability-guard.ts`,
`decideAvailabilityGuard({ claims, checked, checkedResults, requested, quoted, today, replyText, ownStays, guardChecked })`,
pure. Inputs: `claims` (the final reply's `availability_claims`, `null` when the structured reply
was missing or invalid), `checked` (stays with a definite `check_availability` result in this run),
`checkedResults` (the texts of those results, at the same index), `requested` (the `get_quote`
inputs), `quoted` (a quote was given), `today` (`YYYY-MM-DD` in the property zone,
`todayIn(facts.timezone, now)`, memoized in the `availability-guard` step result so a replay uses
the same day), `replyText` (used only by the backstop) and `ownStays` (the guest's own confirmed
stays on this unit, issue #215, read with `store.guestStays()`, the RPC
`public.conversation_guest_stays()`, inside the memoized `availability-guard` step, so a replay and
the recheck use the same list; the calendar reports them as busy, so a reply about the guest's own
stay is never checked). `guardChecked` (optional, default `[]`, issue #228): the stays the guard
itself checked before this reply was regenerated; the first pass passes nothing, the recheck in
`guest-reply.ts` passes `[...guard.decision.stays, ...guard.decision.unclaimed]` (issue #230).
The decision (`GuardDecision`) is `{ action: "send" }`, `{ action: "check"; stays; unclaimed }` or
`{ action: "escalate" }`: `stays` are ranges with no result in this run (checked server-side),
`unclaimed` are named ranges whose result is not `Available:` and that have no claim (never
re-checked). Since #230 a `check` is returned when either list is non-empty.

- Structured reply (`src/tenant-agent/reply-tool.ts`): the final model call answers through the
  `send_reply` tool (`SEND_REPLY`, no `execute`), input `{ reply, availability_claims }`. Each claim
  is `{ checkIn, checkOut, claim: "available" | "not_available" | "cannot_check" }`, `reply` must be non-empty
  after trim. Since issue #230 a list longer than 10 (`MAX_CLAIMS`) makes the reply invalid:
  `parseReplyOutput` returns `null`, so the reply is held instead of fanning out into server-side
  checks (it logs `UNSTRUCTURED_REPLY_LOG` once and the span value is `invalid_structured`). The
  limit is not a schema `.max()`, which would change the JSON schema sent to providers.
  `parseReplyOutput` returns `null` for any other invalid input.
  `send_reply` is never in `toolCalls`, `turn.messages` or the eval runner's recorded tool calls.
- Forced tool choice (`reply-model.ts`, `sdkToolChoice`): `toolChoice: "any"` maps to the SDK's
  `required` (some tool must be called, `send_reply` included); `"reply"` forces `send_reply`. Why
  a tool call and not JSON schema / structured outputs: OpenRouter lists `tool_choice` for every
  provider of `deepseek/deepseek-v4-pro` but `structured_outputs` for only some. `src/lib/openrouter.ts` builds two
  clients from one factory (`injectProviderExclusions(init, requireParameters)`, the fetch override,
  because the `providerOptions.openai` schema is closed); both send `provider.ignore` and
  `usage.include`. Since issue #228 only `openrouterToolChoice`, used by the guest reply calls in
  `reply-model.ts`, adds `provider.require_parameters: true`, so OpenRouter routes those calls only
  to providers that honour every sent parameter, `tool_choice` included (issue #215 had added it to
  every request). Embeddings, the M1 agent, the judges and the evals use the plain `openrouter`
  client, without `require_parameters`. If a provider rejects
  `required` or a named tool choice, every reply holds (fail closed). The prompt rule and the
  `send_reply` description ask the model to list EVERY stay the reply says is free or taken,
  including suggested and unchecked dates (the server checks each); a missing `availability_claims`
  key reads as `[]` (`.default([])` in `reply-tool.ts`).
- Output limit: `MAX_OUTPUT_TOKENS` in `reply-model.ts` is 2000 (the `send_reply` JSON plus a
  reasoning model's thinking tokens). A completion with finish reason `length` is returned with
  `truncated: true` instead of throwing (even when empty), and `modelCall` in `guest-reply.ts`
  retries it once as its own step `${stepId}-length` (for example `model-call-0-length`,
  `model-call-guard-length`; one `llm_call` row per paid call, the cut reply counts in the turn's
  tokens). The retry is used whatever its finish reason; there is no second retry.
- Exact match: every claim, and every `get_quote` input when a quote was returned, needs a definite
  `check_availability` result for exactly the same `checkIn`/`checkOut` in this run; missing ones
  return `check` with those stays. Then `available` needs a result starting with
  `AVAILABLE_PREFIX` ("Available:") and `not_available` one starting with `NOT_AVAILABLE_PREFIX`
  ("Not available:"). On the first pass (no `guardChecked`) a claim whose value does not match
  its result (`claimMatches`) is added to `unclaimed`, is not re-checked, and the reply is
  regenerated once with the claims reminder (issue #233); on the recheck (`guardChecked` set) any
  mismatch escalates. A claim on one of `ownStays` is never added to `unclaimed` (issue #236): a mismatch there escalates on the first pass, so `claimsReminder` never lists the guest's own stay. A claim on one of `ownStays` with no result in this run is not checked either (issue #238): it is left out of `stays`, the final match check finds no result and the reply is held, so the guard never checks the guest's own stay or lists it in `claimsReminder`; a `get_quote` input is still checked. A wider or overlapping checked window does not count. `cannot_check` (issue
  #230) needs a result that is exactly `stayErrorText("in_the_past")` or
  `stayErrorText("too_far_ahead")` for the same dates; over `Available:` or `Not available:` it
  follows the same rule (one regeneration, then hold). The prompt rule and the `send_reply` description offer `cannot_check` for dates
  `check_availability` says are in the past or too far ahead.
- Null holds: `claims === null` (missing, plain-text or invalid `send_reply`, or a memoized
  pre-#189 `model-call-<round>` without `availabilityClaims`) returns `escalate`.
- Structured-data warning: a final reply with no valid `send_reply` call logs
  `UNSTRUCTURED_REPLY_LOG` ("[guest-reply] reply without structured data") with only
  `{ runId, model }`, never the reply text: inside the `availability-guard` step for the loop reply,
  and inside the `model-call-guard` step for the regenerated reply (so an Inngest replay does not log
  it twice); a cut reply logs only on its last attempt. Since issue #233 a `send_reply` call
  rejected only for listing more than `MAX_CLAIMS` (10) claims logs `TOO_MANY_CLAIMS_LOG`
  ("[guest-reply] reply with too many availability claims") with `{ runId, model, count }` instead
  (`tooManyClaimsCount` in `reply-tool.ts`, the optional `tooManyClaims` field on `GeneratedReply`;
  an old memoized reply without it logs as before), at the same two sites and still never the reply
  text. The hold and the `invalid_structured` span value are unchanged.
- Backstop: since issue #215 the backstop runs on every reply, not only when `availability_claims`
  is empty. Each range the reply names (`parseStays`) is compared with the run's facts: a range that
  is one of the claims or one of `ownStays` needs nothing. Since issue #230 every named range whose
  result in this run is not `Available:` (`Not available:`, in the past, too far ahead) must be
  claimed, whatever the wording (no word gate): without a claim it goes into `unclaimed` (which
  since issue #233 also holds first-pass claims that do not match their result; the field name is
  kept so memoized `availability-guard` steps still read), is not re-checked, and the reply is regenerated once with the claims reminder; on the recheck anything
  but `send` holds, so a reply that still leaves it unclaimed is held. The availability word list
  (`normalizeText` matches `AVAILABILITY_WORD_PATTERN`) now applies only to named ranges with no
  result in this run: those join `stays` with the claims and quoted stays to verify and are checked
  server-side (without the gate every reply naming a range, such as check-in and check-out times,
  would cost a check and a paid regeneration). The word list: available, unavailable, availability, vacant, taken, disponivel(s),
  disponibilidade, livre(s), disponible, disponibilidad, libre(s), frei, verfugbar, the `ocupad`
  stem, "is/are/be/still/it free" and "free from/on/for/between". Booked and reserved words are not
  in it (they describe the guest's own booking). Accepted trade-offs: a dateless claim ("Yes, it is
  available!") with empty claims is sent, and so is an unclaimed range whose result is
  `Available:` (its wording is not read); ranges `parseStays` cannot read ("next weekend", "the 8th
  until the 14th") are judged only by the claims.
- Guard-checked ranges (issue #228): `guardChecked` is every range the guard checked or asked to
  claim (`[...stays, ...unclaimed]`, issue #230). After the claims-vs-results lookup, every stay in
  `guardChecked` that `parseStays(replyText, today)` finds in the reply text (no availability-word
  gate: the guard checked that range itself) must be one of the claims, otherwise `escalate`; the
  existing claims-vs-results comparison then enforces the matching value. A regenerated reply that
  no longer names the range is sent.
- Removed heuristics (issue #189): the prose stay gate and its clause and amenity rules (#177,
  #183), the newest-of-last-10 guest messages stay source (#188, `guestTexts`), `calendarCalled`,
  the outside-every-window date rule, `findDates` and `mayRegenerate`.
- Stay parser `src/tenant-agent/stay-text.ts`: exports `normalizeText` (NFKD, marks stripped,
  lowercase, en dash to `-`) and `parseStays(text, today)`, used only by the backstop. It reads ISO
  pairs, ranges in words (English, Portuguese, Spanish, French, German), day-first numeric ranges
  and "DATE for N nights"; a date without a year is its next occurrence on or after `today`, and a
  single date or a time is never a stay.
- Outcomes: `send`, `check` (stays) or `escalate`.
- Definite only: `isDefiniteAvailability(text)` in `availability-tool.ts` accepts "Available:",
  "Not available:", or exactly the `in_the_past` / `too_far_ahead` stay error text (the calendar's
  own answer, sent without a host); a stale or degraded calendar or an error is not a check. Each
  definite text joins `checkedResults`.
- Outcomes in `guest-reply.ts`: `check` runs `check_availability` server-side as steps
  `availability-guard-<i>`, only for `decision.stays`, and appends the tool call and result to the
  messages and `turn.messages`; when `stays` is empty (only `unclaimed`) no tool call or result
  message is appended (issue #230). When every result is definite, the guard's stays and results
  join `checked`/`checkedResults` first (so the reminder states the guard check's result), then a
  system message `claimsReminder(required, checkedStays, checkedResults)` ("Your reply names these
  stays. Their check results: <checkIn> to <checkOut>: <label>; .... The reply text must say the
  same, and list each one in availability_claims with that value (cannot_check for in the past or
  too far ahead).", `required = [...stays, ...unclaimed]`; each label comes from the tool's own
  result text only, `resultLabel`: available, not available, in the past, too far ahead) is pushed to
  `messages` only, never to `turn.messages`, so it is an instruction for that call and never part
  of the saved conversation (`reply-model.ts` passes `allowSystemInMessages: true` to
  `generateText`, because this server-built reminder is the only system message in `messages` and
  the SDK otherwise logs a prompt-injection warning on every `model-call-guard` call, issue #232);
  then the reply is regenerated once with `toolChoice: "reply"` (forced
  `send_reply`) as step `model-call-guard`, and `decideAvailabilityGuard` runs again inline on
  `regenerated.availabilityClaims ?? null` (no new step, the memoized `today`,
  `ownStays: guard.ownStays` and
  `guardChecked: [...guard.decision.stays, ...guard.decision.unclaimed]`); anything but `send`
  holds for the host (no second check, no loop). If any result is not definite (stale or degraded
  calendar, error), no model call is made and the run holds. `escalate`, and any hold, escalates
  the guest question and saves `HOLDING_REPLY_TEXT`. Fail closed: an unverified claim is never
  sent. `readGuardStep` reads a stored `availability-guard` step in three shapes:
  `{ decision, today, ownStays }`, `{ decision, today }` (pre-#215, `ownStays` reads as `[]`, fail
  closed: the stay is checked) and the pre-#176 `{ action }` (then `today` is recomputed), so
  replaying an old run never throws. A stored `check` decision from before #230 has no
  `unclaimed` and reads it as `[]`.
- Host-only top match (`privateTopMatch`): when a host-only entry is the top knowledge-base match,
  no `availability-guard-<i>` check and no `model-call-guard` run, and `escalate` does not set the
  hold; the secret check withholds and escalates anyway.
- It runs after the tool loop and before `secret-check` and `save-reply`; the decision is in span
  `tenant_agent.availability_guard` with attribute `gca.availability_guard`,
  `guardSpanValue(claims, decision)`: `invalid_structured` when the claims are `null` (a provider
  that ignored the forced call, a cut or malformed object), else the decision's action, so a missing
  structured reply is told apart from a wrong claim. Since issue #228 the `model-call-guard` step
  also sets `gca.availability_guard = invalid_structured` on its own span when the regenerated reply
  has no valid `send_reply` call (set inside the step, so a replay does not set it twice); a valid
  regenerated reply sets no value there.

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
- Issue #168: `tests/tenant-agent/stay-text.unit.test.ts` (ISO pairs, a shared month in several languages, month first, two full dates across the new year, numeric ranges, a past date rolls to the next year; no stay for a single date, a time, "may" or an impossible range); `availability-guard.unit.test.ts` "the backstop for a reply with no claims (issues #141, #168)"; `guest-reply.unit.test.ts` "holds a regenerated reply that offers a stay nobody checked", "does not count a degraded calendar check as a check" and "runs no paid guard call when a host-only entry is the top match".
- Issue #177: `availability-guard.unit.test.ts` "needs a result for exactly the claimed dates (issues #141, #177)" (a claim for a stay never checked, only the unchecked claims, a claim inside but not equal to a checked stay, the latest result for a stay checked twice); `stay-text.unit.test.ts` "parseStays ordinal and nights forms (issue #177)"; `availability-tool.unit.test.ts` `isDefiniteAvailability`; `guest-reply.unit.test.ts` "accepts an availability-guard step stored in the old shape" and "runs the guard check of an old-shape availability-guard step".
- Issue #183: `availability-guard.unit.test.ts` "compares each claim with the calendar (issue #183)" (never a yes over a busy range, a yes after too far ahead holds, the too far ahead answer with no claims goes through the backstop check, a matching no and yes send); `guest-reply.unit.test.ts` "does not re-check an old stay when a booked guest asks for the keys", "holds a yes after a too far ahead result" and "holds a yes about a busy date after a Not available result".
- Issue #188: `availability-guard.unit.test.ts` "sends replies with no claims that are not about a stay (issues #141, #183, #188)" (the guard reads no guest history, so the umbrellas reply is sent after any conversation).
- Issue #189: `availability-guard.unit.test.ts` "a missing or invalid structured reply (issue #189)" plus the backstop block "the backstop for a reply with no claims (issues #141, #168)"; `reply-tool.unit.test.ts` (`parseReplyOutput` rejects every malformed object); `reply-model.unit.test.ts` (forced `required` / `send_reply` tool choice, `send_reply` parsing, invalid input to `null` without throwing, a mixed round drops `send_reply`); `guest-reply.unit.test.ts` (plain-text or old-shape memoized reply held, a claim checked and regenerated with `"reply"`, step ids unchanged); `prompt.unit.test.ts` "answers through send_reply and records every availability statement (issue #189)".
- Issue #215: `supabase/tests/conversation_guest_stays.test.sql` (the RPC's access and rows); `availability-guard.unit.test.ts` "the backstop compares with the run's facts (issue #215)" (an unclaimed suggestion next to a claimed refusal is checked, a range with a matching result or a claim is sent, a booked guest's own stay is sent and checked for anyone else) and "pins replies the date parser has no range for (issue #215)"; `guest-reply.unit.test.ts` (no guard check for a range already checked or the guest's own stay, the unclaimed suggestion checked and regenerated, "a reply cut by the output limit", the structured-data warning, `guardSpanValue`); `reply-model.unit.test.ts` (`truncated`); `reply-tool.unit.test.ts` (`sendReplyTool` asks for every stated stay, missing `availability_claims` reads as `[]`); `agent-db.unit.test.ts` (`guestStays`); `tests/lib/openrouter.unit.test.ts` (`require_parameters`); `prompt.unit.test.ts` (the every-stay rule).
- Issue #228: `availability-guard.unit.test.ts` "a range the server checked must be claimed with a matching value (issue #228)" (scenario B: asks for the claim of an unclaimed yes over `Not available:`, without a re-check, issues #228, #230; scenario A: a recheck that repeats the unclaimed suggestion is not sent; a guard-checked range left unclaimed holds even when `Available:`; a guard-checked claim must match; a claimed refusal and an unclaimed `Available:` range are sent; "a reply naming 11 ranges with 10 claims") and the backstop cases that ask for the claim of an unclaimed refusal left out after `Not available:`, of the unclaimed too far ahead answer and of an unclaimed refusal next to a claimed range (without a re-check, issues #228, #230); `guest-reply.unit.test.ts` "an unclaimed too far ahead answer that names the range the run already checked (issue #228)", "the regenerated reply's span value (issue #228)" and the scenario A / B runs (a yes with no claims over `Not available:` is regenerated and held, a claimed refusal is saved with no guard check); `reply-tool.unit.test.ts` (accepts 10); `reply-model.unit.test.ts` (the reply uses `openrouterToolChoice`); `openrouter.unit.test.ts` (the plain body has no `require_parameters`, the tool-choice body has it, other provider fields kept).
- Issue #230: `availability-guard.unit.test.ts` "the claim rule is keyed on the run's results (issue #230)" (a yes with no listed word or the January yes over `Not available:` needs a claim; the same text over `Available:` or with no result is sent; the guest's own stay needs no claim), "cannot_check (issue #230)" (sends only over the in the past or too far ahead result, escalates otherwise, a `cannot_check` claim with no result is checked) and "claimsReminder names each stay to claim" (replaced in issue #233); `guest-reply.unit.test.ts` (an unclaimed too far ahead answer and an unclaimed refusal after `Not available:` are regenerated without a re-check, the `model-call-guard` messages carry the reminder, a reply claiming `cannot_check` is sent, one still unclaimed is held, "holds a reply with 11 claims and logs it once"); `reply-tool.unit.test.ts` ("rejects 11 claims", "accepts a cannot_check claim", "offers cannot_check for a stay the calendar cannot check"); `prompt.unit.test.ts` (the every-stay rule offers `cannot_check`).
- Issue #232: `reply-model.unit.test.ts` "allows the server-built system message in messages (issue #232)".
- Issue #233: `availability-guard.unit.test.ts` "claimsReminder states each stay's result (issue #233)" (not available, available, too far ahead, in the past, "joins two stays with a semicolon") and "regenerates once on a first-pass claim that does not match its result (issue #233)" (the recheck escalates), plus the first-pass mismatch cases now returning `check` with the range in `unclaimed` and escalating with `guardChecked`; `guest-reply.unit.test.ts` "states the guard check's result in the reminder (issue #233)", "a first reply whose claim does not match its result (issue #233)" (regenerated without a re-check and saved; held when still wrong), "sends a regenerated reply that keeps the wrong text with a matching claim (issue #233, known limit)" (pins the limit: the guard reads claims, not text) and "holds a reply with 11 claims and logs it once" (now `TOO_MANY_CLAIMS_LOG` with the count); `reply-tool.unit.test.ts` "counts the claims of an otherwise valid reply with more than 10 (issue #233)"; `reply-model.unit.test.ts` "reports the claim count of a send_reply call with 11 claims (issue #233)" and "sets no claim count on a valid send_reply call".
- Issue #236: `availability-guard.unit.test.ts` "a claim on the guest's own stay keeps its exemption (issue #236)" (a yes on the guest's own stay over `Not available:` escalates on the first pass and never returns `check`; the same claim from another guest regenerates; next to another mismatched claim only the other stay is in `unclaimed`); `guest-reply.unit.test.ts` "holds a yes on the booked guest's own stay without a regeneration (issue #236)" (held for the host with no `model-call-guard` step and no reminder).
- Issue #238: `availability-guard.unit.test.ts` "a claim on the guest's own stay with no result is never checked (issue #238)" (the claim is held without a check or a reminder; the same claim from another guest is checked; next to another unchecked claim only the other stay is checked); `guest-reply.unit.test.ts` "holds a yes on the booked guest's own stay with no check round and no reminder (issue #238)".
- Issue #160: `supabase/tests/booking_busy_rows.test.sql` (confirmed bookings and live holds come out of `private.unit_busy_rows` and are busy in `check_availability`, for the owner and the agent token, and in `public_busy_days`; a hold past its expiry whose status is still `hold`, an expired and a cancelled booking are not; back-to-back stays are available; a booking next to a blocked date merges into one run).

- Issue #162: `tests/tenant-agent/booking-link.unit.test.ts` (`bookingLinkBaseFromEnv` is null unless the flag is exactly `"true"`, strips trailing slashes; `bookingLink` builds the booking page link); `quote-tool.unit.test.ts` "runGetQuote booking link" (the link and the note end the quote when bookings are on and the unit is bookable; no `unit_bookable` call while off; no link for an unbookable unit; no link and no `unit_bookable` call on a quote error, busy dates or a stale calendar); `prompt.unit.test.ts` (the no-booking rule while links are off, only that rule swapped for the booking link rule while on); `agent-db.unit.test.ts` (`unitBookable`); the eval case `availability-quote-booking-link` (see `tenant-agent-offline-evals.md`); `supabase/tests/booking_hold.test.sql` (`unit_bookable`, `quote_stay` unchanged).
- Issue #197: `quote-tool.unit.test.ts` (the link for a check-out on the horizon day, no link and `BOOKING_HORIZON_TEXT` one day after it, no `bookingHorizon` call for an unbookable unit); `agent-db.unit.test.ts` (`bookingHorizon`); `supabase/tests/booking_switch_hold_cap.test.sql` (`unit_bookable` false while the switch is off, `unit_booking_horizon` access).

## Notes

- Most of the change is in `apps/guest-communication-agent`; it also touches `supabase/` and `apps/web`.
- Known limit (issue #233): the guard compares claims with results, never the reply text. The
  claims reminder only asks the model to make the text agree, so a regenerated reply with the wrong
  text and a matching claim is sent.
- `evals/baseline.json` has an `availability` row (66.7, 24/36) that `--check` compares like every other category.
- The paid eval baseline (#145, `evals/baseline.json`) must be re-run for issues #189, #215, #228 and #230 (`yarn workspace guest-communication-agent eval`, real model, costs money; the owner runs it, the test phase does not).
- Extension points: bookings are in `private.unit_busy_rows` (issue #160), as a `union all` of confirmed bookings and holds with `hold_expires_at > now()`, with the `start_date < p_to and end_date > p_from` predicate on the plain columns. An expired hold whose status is still `hold` (the sweeper has not run yet) is not busy. M4.3 expires stale holds of the unit before it inserts a booking, because `booking_no_overlap` checks status only and would still refuse those dates. Never add busy rows to `private.unit_busy_runs` or `private.unit_busy_ranges_raw` directly. Seasonal prices are now applied inside `quote_stay` (issue #96, `price_period`). Public signatures stay.
