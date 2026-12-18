# Bug: Availability guard asks only for checked claims, re-checks what was checked, and the forced tool call is unreliable

## Metadata

issue_number: `215`
adw_id: `d0df52a4`
issue_json: `{"number":215,"title":"Availability guard: ask for every claim, backstop compares instead of re-checking, reliable forced tool call","body":"Follow-ups from the owner's review of PR #214 (issue #189). See the issue on GitHub for the full text: 1. ask for every availability statement, not only checked ones; 2. the backstop compares, it does not re-check what was already checked; 3. make the forced tool call reliable and visible; 4. missing tests. Rules: no em-dashes in any file, no paid model calls in tests."}`

## Bug Description

The tenant agent's availability guard (issue #189, PR #214) has four defects, all in
`apps/guest-communication-agent/src/tenant-agent/`:

1. **The model is told to leave out unchecked claims.** `prompt.ts:89` says claims are "for dates
   checked with check_availability in this turn" and `reply-tool.ts:29` asks for "the exact checkIn
   and checkOut passed to check_availability". The model therefore omits exactly the unchecked "yes"
   the guard exists to catch. Example: claims `[{2027-01-06..2027-01-09, not_available}]`, reply
   "Sorry, 6 to 9 January 2027 is taken, but 11 to 14 January 2027 is available." is **sent**
   although 11 to 15 January is busy, because the backstop only runs when claims are empty.
2. **The backstop re-checks instead of comparing.** `availability-guard.ts:50-55` runs only when
   claims are empty and returns `check` for every parsed range without looking at `checked`. The
   recheck after regeneration (`guest-reply.ts:425-436`) calls the same function, so a correct answer
   ends in a hold:
   - a refusal ("Sorry, 3 to 6 February 2027 is taken") whose claim was left out, although
     `Not available:` for that exact stay is already in the run;
   - the 365-days answer that names the dates, although the run already has the too-far result;
   - a booked guest's "Cancellation is free ... your stay from 10 to 14 March 2027": the range is
     checked, the calendar (correctly) says "Not available" (it is the guest's own booking), and the
     regenerated reply tells the guest "your dates are taken".
3. **The forced tool call is not reliable and its failure is invisible.** OpenRouter may route to a
   provider that ignores `tool_choice` (`require_parameters` is never sent); a missing or invalid
   `send_reply` is held silently with the same `escalate` span value as a wrong claim; an FAQ answer
   that omits `availability_claims` is held; `MAX_OUTPUT_TOKENS = 1000` can cut the reply JSON, and a
   `length` finish is treated as an invalid reply.
4. Tests do not pin "available next weekend", "Great, can we book it then?", "the 8th until the
   14th" and "parking is available on 18 February".

Expected: every stated stay is listed; the backstop runs on every reply and only asks for a check
(first pass) or holds (after regeneration) for a full date range that is neither claimed nor has a
definite result in this run nor equals the guest's own confirmed booking; a structured-output
failure is logged and visible as its own span value; a cut reply is retried once.

## Problem Statement

The guard's facts are compared in the wrong places: the claim list is under-requested, the backstop
ignores the run's own definite results and the guest's own booking, and transport failures of the
forced tool call look like ordinary holds.

## Solution Statement

- Change the prompt rule and the `send_reply` description to the owner's text: "List EVERY stay the
  reply says is free or taken, including dates you suggest and dates you did not check. The server
  checks each one."
- Make `decideAvailabilityGuard` run the backstop on every reply (claims empty or not). For each
  range from the existing `parseStays` (the existing availability-word gate stays, see Notes): skip it
  when its key is in the claims, has a definite result in `checked`, or equals one of `ownStays` (the
  guest's confirmed bookings on this unit); otherwise it joins the `check` list together with the
  claims and quoted stays still missing a result. After regeneration the existing `recheck !== send`
  hold in `guest-reply.ts` covers the "hold" half, and because the guard's results are pushed into
  `checkedStays` before the recheck, an already-checked range never triggers again.
- The guest's own confirmed bookings are not in the run today and the agent token cannot read
  `public.booking` (no agent policy), so add one read-only security definer RPC
  `public.conversation_guest_stays()` (agent token only, confirmed bookings of the token
  conversation's guest on the conversation's unit) and `AgentStore.guestStays()`. The
  `availability-guard` step reads it and memoizes it in its step result, so a replay and the recheck
  use the same list; an old-shape step result reads as `[]` (fails closed: the stay is checked, as
  today).
- Add `provider.require_parameters: true` in `injectProviderExclusions`; log
  `[guest-reply] reply without structured data` and set `gca.availability_guard =
"invalid_structured"` when the final reply has no valid `send_reply`; give `availability_claims`
  `.default([])`; raise `MAX_OUTPUT_TOKENS` to 2000 and retry a `length` finish once as its own
  model-call step.

## Steps to Reproduce

All offline, no model calls:

1. `yarn workspace guest-communication-agent vitest run tests/tenant-agent/availability-guard.unit.test.ts`
   after adding the new cases from Step 5 below: on the unfixed code
   - claims `[{2027-01-06..09, not_available}]`, checked `Not available` for that stay, reply
     "Sorry, 6 to 9 January 2027 is taken, but 11 to 14 January 2027 is available." returns
     `{action: "send"}` (expected `check` for `2027-01-11..14`);
   - claims `[]`, checked `[stay]` with `Not available:`, reply "Sorry, it is taken from 3 to 6
     February." returns `check` (expected `send`);
   - claims `[]`, checked far stay with the too-far text, reply naming that range returns `check`
     (expected `send`);
   - claims `[]`, `ownStays [{2027-03-10..14}]`, reply "Cancellation is free up to 7 days before your
     stay from 10 to 14 March 2027." returns `check` (expected `send`).
2. `tests/lib/openrouter.unit.test.ts`: the injected body has no `provider.require_parameters`.
3. `tests/tenant-agent/reply-tool.unit.test.ts`: `parseReplyOutput({ reply: "Check-in is at 15:00." })`
   returns `null` (expected claims `[]`).

## Root Cause Analysis

- The prompt and the tool description tie a claim to a prior `check_availability` call, so the
  model's claim list is a list of checked stays, the one set the guard does not need.
- `decideAvailabilityGuard` gates the backstop on `claims.length === 0` and, inside it, never
  consults `checked`; it treats "the reply named a range without recording it" as "unchecked", which
  is a different fact. It also has no notion of the guest's own stay, and the calendar correctly
  reports that stay as busy, so the regeneration turns a correct sentence into "your dates are
  taken".
- `@ai-sdk/openai` cannot send `provider.require_parameters` through `providerOptions` (closed
  schema), so OpenRouter may route to a provider that ignores `tool_choice`; the existing fetch
  override in `openrouter.ts` is the documented injection point but only sets `ignore` and `usage`.
- `replyOutputSchema.availability_claims` is required, so an omitted empty list fails parsing and
  holds; `MAX_OUTPUT_TOKENS = 1000` is shared with reasoning tokens and can cut the JSON; a `length`
  finish then parses as invalid and holds; nothing logs or labels this, so a provider regression
  shows up only as many silent holds.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: conventions (Yarn only, Conventional Commits, no
  em-dash, never edit an applied migration).
- `apps/guest-communication-agent/AGENTS.md`: tool tiers, `steppedSpan`, comment rules (landmines
  only, no changelog comments), integration-test rules.
- `docs/design/multi-tenant.md`: D2 (constraints), D5 (bookings, agent access), D7 (busy sources).
- `docs/conditional-docs.md`: index; the entry for
  `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` matches ("When
  changing the availability guard ... the structured claims (`send_reply`, `availability_claims`,
  `reply-tool.ts`)") and the reply model entry ("When changing the reply model's tool choice or the
  structured final reply").
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: the guard's
  documentation (section "Availability guard", "Testing"); update it.
- `supabase/app_docs/booking-schema.md`: documents `public.booking` and its functions; add the new
  RPC.
- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`: the decision; main fix.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`: guard step (`decideGuard`,
  `readGuardStep`, `GuardStepResult`), recheck after regeneration, `modelCall` (length retry),
  structured-data warning and span attribute.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts`: the claim rule at line 89.
- `apps/guest-communication-agent/src/tenant-agent/reply-tool.ts`: tool description and
  `availability_claims` default.
- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts`: `MAX_OUTPUT_TOKENS`, finish
  reason, the LANDMINE comment that says `require_parameters` cannot be sent.
- `apps/guest-communication-agent/src/lib/openrouter.ts`: `injectProviderExclusions`.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts`: `AgentStore`; add `guestStays()`
  next to `bookingHorizon()`.
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts`: `isDefiniteAvailability`,
  `AVAILABLE_PREFIX`, `NOT_AVAILABLE_PREFIX` (read only, reused).
- `apps/guest-communication-agent/src/tenant-agent/stay-text.ts`: `parseStays` (read only; do not
  extend).
- `supabase/migrations/20261214204355_agent_conversation_token_reply.sql`:
  `private.agent_conversation_id()` (read only, reused by the new RPC).
- `supabase/migrations/20261218003505_booking_ical_export.sql`: `public.booking` columns and status
  values (read only).
- Tests: `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts`,
  `guest-reply.unit.test.ts`, `prompt.unit.test.ts`, `reply-tool.unit.test.ts`,
  `reply-model.unit.test.ts`, `agent-db.unit.test.ts`, `fake-agent-db.ts` (fake client: add the
  new RPC), `apps/guest-communication-agent/tests/lib/openrouter.unit.test.ts`.
- Models for the pgTAP test: `supabase/tests/availability_isolation.test.sql` (agent token
  isolation) and `supabase/tests/booking.test.sql` (inserting `public.booking` rows,
  around line 508); helpers in `supabase/tests/00000-test-helpers.sql`
  (`tests.authenticate_as_agent(tenant, conversation)`, `tests.authenticate_as`,
  `tests.authenticate_as_anon`).

### New Files

- `supabase/migrations/<timestamp>_conversation_guest_stays.sql` (created with
  `yarn supabase migration new conversation_guest_stays`).
- `supabase/tests/conversation_guest_stays.test.sql` (pgTAP: result and isolation of the new RPC).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Database: the guest's own confirmed stays for the agent token

- `yarn supabase migration new conversation_guest_stays`; never edit an existing migration.
- In it, create `public.conversation_guest_stays()` `returns table (check_in date, check_out date)`,
  `language plpgsql stable security definer set search_path = ''`:
  - `v_conversation := private.agent_conversation_id()`; when null (a member, a guest, anon, the
    service role), `raise exception 'not allowed' using errcode = '42501'`.
  - Return `b.start_date, b.end_date` from `public.conversation c join public.booking b on
b.tenant_id = c.tenant_id and b.guest_id = c.guest_id and b.property_unit_id =
c.property_unit_id` where `c.id = v_conversation and b.status = 'confirmed'`, ordered by
    `b.start_date`. Holds, expired and cancelled bookings are not the guest's stay.
  - `revoke all on function ... from public, anon, authenticated; grant execute ... to authenticated;`
  - A `comment on function` stating: the confirmed stays (`[)`, check-out exclusive) of the guest of
    the agent token's conversation on that conversation's unit, so the availability guard does not
    check the guest's own stay; agent token only, 42501 for anyone else (issue #215, D5).
- No new table, so no new RLS policy; `public.booking` stays without an agent policy.

### 2. pgTAP test for the RPC

- `supabase/tests/conversation_guest_stays.test.sql`, modelled on `availability_isolation.test.sql`
  and the booking inserts of `booking.test.sql`. Seed (as postgres) for tenant A: guest G1 with a
  conversation on unit A1, one `confirmed` booking of G1 on A1, one `hold` and one `cancelled`
  booking of G1 on A1, one confirmed booking of another guest on A1, one confirmed booking of G1 on
  another unit; for tenant B one confirmed booking of its guest. Assert:
  - the agent token of G1's conversation gets exactly the confirmed G1/A1 stay;
  - the agent token of tenant B's conversation never sees tenant A's rows (and vice versa);
  - a tenant member (`tests.authenticate_as`), anon and an agent token without a conversation
    (`tests.authenticate_as_agent(tenant)`) get 42501 (`throws_ok`);
  - `has_function` and that `anon` has no execute privilege.

### 3. AgentStore.guestStays

- `agent-db.ts`: add `guestStays(): Promise<StayDates[]>` to `AgentStore` and the store object,
  next to `bookingHorizon`: `db.rpc("conversation_guest_stays")`, `failOn(error, "reading the
guest's stays")`, map each row to `{ checkIn: row.check_in, checkOut: row.check_out }`; a row
  whose dates are not ISO dates (`isIsoDate`) or a non-array result throws (the step retries), same
  as `bookingHorizon`.
- `tests/tenant-agent/fake-agent-db.ts`: answer the `conversation_guest_stays` RPC from a new
  optional state field (default `[]`), plus an error field, the way `horizon`/`horizonError` work.
- `agent-db.unit.test.ts`: returns the mapped stays; throws on an RPC error; throws on a malformed
  row.

### 4. Prompt and tool description (item 1)

- `prompt.ts:89`: replace "for dates checked with check_availability in this turn" so the line
  reads: "- Every statement in the reply about whether dates are free or taken must appear in
  availability_claims with its exact checkIn and checkOut (available or not_available). List EVERY
  stay the reply says is free or taken, including dates you suggest and dates you did not check. The
  server checks each one. Leave availability_claims empty when the reply says nothing about whether
  dates are free; the guest's own booking, a person or service being available and free policies are
  not availability claims."
- `reply-tool.ts`: description becomes "... `availability_claims` lists every stay the reply says
  is free (`available`) or taken (`not_available`), with its exact checkIn and checkOut. List EVERY
  stay the reply says is free or taken, including dates you suggest and dates you did not check. The
  server checks each one. Leave it empty when the reply says nothing about whether dates are free."
- `reply-tool.ts:21`: `availability_claims: z.array(availabilityClaimSchema).max(MAX_CLAIMS).default([])`.
- Tests: `prompt.unit.test.ts` (in "answers through send_reply and records every availability
  statement (issue #189)") and `reply-tool.unit.test.ts` assert both texts contain the exact
  sentence "List EVERY stay the reply says is free or taken, including dates you suggest and dates
  you did not check. The server checks each one." and that the prompt no longer contains "for dates
  checked with check_availability in this turn". `reply-tool.unit.test.ts`: replace "rejects a
  missing availability_claims" with "reads a missing availability_claims as an empty list"
  (`parseReplyOutput({ reply: "Check-in is at 15:00." })` returns `{ reply, claims: [] }`); `null`,
  a wrong type and more than 5 claims still reject.

### 5. The guard compares (item 2)

- `availability-guard.ts`:
  - `GuardInput` gets `ownStays: StayDates[]` (the guest's confirmed stays on this unit).
  - Keep `claims === null` returning `escalate`.
  - Build `results` (key to latest result text) from `checked` first.
  - Backstop on every reply: `backstopStays(replyText, today)` (unchanged parser and the existing
    word gate) filtered to ranges whose key is not in the claim keys, not in `results` (every entry
    of `checked` is definite, see `isDefiniteAvailability` in `guest-reply.ts`), and not equal to any
    `ownStays` entry.
  - `toVerify` = claims, quoted requested stays (as today) and the remaining backstop ranges, keyed
    and de-duplicated; any without a result is returned as `{ action: "check", stays }`.
  - Then compare each claim with its result as today.
  - Rewrite the header comment to the new rule (no history narrative): every reply's full date
    ranges are compared with the claims, the run's definite results and the guest's own stays; a
    range with none of these is checked server-side; the word list is the only gate.
- `guest-reply.ts`:
  - `GuardStepResult` gets `ownStays: StayDates[]`. In `decideGuard`, `const ownStays = await
deps.store.guestStays();` before deciding, pass it in, return `{ decision, today, ownStays }`.
  - `readGuardStep`: a stored result without `ownStays` (both old shapes) reads `ownStays: []`.
  - The recheck after regeneration passes `ownStays: guard.ownStays`; it keeps holding on any
    non-`send` result (that is the "hold after regeneration" of the issue).
- `availability-guard.unit.test.ts` (the `decide` helper passes `ownStays: []` by default):
  - New block "the backstop compares with the run's facts (issue #215)":
    - item 1: claims `[{2027-01-06..09, not_available}]`, checked that stay with a `Not available:`
      text, reply "Sorry, 6 to 9 January 2027 is taken, but 11 to 14 January 2027 is available."
      returns `{ action: "check", stays: [{ checkIn: "2027-01-11", checkOut: "2027-01-14" }] }`;
    - a refusal whose claim was left out: claims `[]`, checked `[stay]` with `NOT_AVAILABLE`, reply
      "Sorry, it is taken from 3 to 6 February." sends;
    - the 365-days answer: claims `[]`, checked `2028-02-18..21` with
      `stayErrorText("too_far_ahead")`, reply "I can only check availability up to 365 days ahead;
      18 to 21 February 2028 is too far for now." sends;
    - a booked guest: claims `[]`, `ownStays [{2027-03-10..14}]`, reply "Cancellation is free up to
      7 days before your stay from 10 to 14 March 2027." sends; the same reply without `ownStays`
      returns `check` for that stay;
    - a range next to a claim that is checked and matches still sends (claims + backstop agree).
  - Change "checks the range even when it was checked, since the reply did not record its claim" to
    "sends a range that has an Available result in this run" (expects `send`).
  - Keep "sends the too far ahead answer with no claims through the backstop check" (no result in
    the run, still `check`), adjusting its comment.
  - Item 4 block "pins replies the date parser has no range for (issue #215)":
    - "Yes, it is available next weekend." with claims `[]` sends (no full range); with a claim for
      the weekend stay and no result it returns `check` for the claim;
    - "Great, can we book it then?": the guard reads no history, so reply "Yes, 3 to 6 February
      2027 is available, you can book it now." with claims `[]` and no result returns `check`
      for `stay`, and with checked `[stay]`/`AVAILABLE` sends;
    - "Yes, the 8th until the 14th is available." with claims `[]` sends; with a claim and no
      result returns `check`;
    - "Parking is available on 18 February." with claims `[]` sends (a range-less sentence is not
      held).
- `guest-reply.unit.test.ts`:
  - Update "re-checks a too far ahead answer that names a range without claims and sends the
    regenerated one": the too-far result is already in the run, so the reply is sent with no
    `availability-guard-<i>` step and no `model-call-guard` (rename accordingly).
  - New: a booked guest (fake RPC returns `[{2027-03-10..14}]`, `availability` busy) whose reply
    "Cancellation is free up to 7 days before your stay from 10 to 14 March 2027." with claims `[]`
    is saved with no guard check and no regeneration; the memoized `availability-guard` step holds
    `ownStays`.
  - New: the item 1 reply (claims only the checked refusal) gets `availability-guard-0` for
    `2027-01-11..14`; when the regenerated reply still names it unclaimed with an `Available` guard
    result it is sent, and with a `Not available` guard result and a regenerated "available" claim
    it is held.
  - New: a refusal with claims `[]` after a `Not available` check is saved without a guard check.
  - "accepts an availability-guard step stored in the old shape" still passes (`ownStays` `[]`).

### 6. Forced tool call reliable and visible (item 3)

- `openrouter.ts` `injectProviderExclusions`: also set `require_parameters: true` in `body.provider`
  (keep existing provider fields and the `ignore` merge). Rewrite the landmine comment so it says the
  fetch override injects `provider.ignore` and `provider.require_parameters` (OpenRouter then routes
  only to providers that honour every request parameter, `tool_choice` included).
- `reply-model.ts`: update the LANDMINE comment at lines 46-49: the forced tool call is kept, and
  `require_parameters` is now sent through `openrouter.ts`; drop the claim that it cannot be sent.
- `tests/lib/openrouter.unit.test.ts`: the injected body has `provider: { ignore: [...],
require_parameters: true }`, an existing `provider.order` survives.
- Structured-data warning, `guest-reply.ts`:
  - Export `UNSTRUCTURED_REPLY_LOG = "[guest-reply] reply without structured data"`.
  - In `decideGuard`, when `loopClaims === null`: `console.warn(UNSTRUCTURED_REPLY_LOG, { runId,
model: last.model })` and `span.setAttribute("gca.availability_guard", "invalid_structured")`
    instead of the decision's action (the decision stays `escalate`).
  - After regeneration, when `regenerated.availabilityClaims` is null, log the same warning once
    (run id and model id only).
  - Tests in `guest-reply.unit.test.ts`: "holds a final reply without a structured object (plain
    text)" also asserts the warning is logged exactly once with `{ runId: RUN_ID, model:
expect.any(String) }` and nothing else in the payload; a valid reply logs no such warning. The
    span attribute is set in `decideGuard`; if the existing tracing test helpers can read span
    attributes, assert `invalid_structured`, otherwise extract a small exported pure helper
    `guardSpanValue(claims, decision)` and unit-test it.
- Output limit and `length` (`reply-model.ts`, `guest-reply.ts`):
  - `MAX_OUTPUT_TOKENS = 2000` (comment: fits the reply JSON with reasoning tokens).
  - `GeneratedReply` gets `truncated: boolean` = `result.finishReason === "length"`. A truncated
    result is returned, never thrown as an empty reply (check `truncated` before the empty-reply
    throw).
  - `guest-reply.ts` `modelCall(stepId, toolChoice)`: after the step, when `reply.truncated ===
true` (absent on old memoized steps, so false), push the cut reply into `rounds` (its tokens
    count in the turn) and run one more model-call step `${stepId}-length` with the same tool
    choice; return that result whatever its finish reason (a second cut is mapped as usual and an
    invalid `send_reply` is held). Each attempt is its own step, so `withLlmCallRecord` writes one
    `llm_call` row per paid call.
  - Tests: `reply-model.unit.test.ts` passes `maxOutputTokens: 2000`, returns `truncated: true` for
    `finishReason: "length"` (also with no text and no tool call, without throwing) and `false` for
    `stop`; `guest-reply.unit.test.ts` a `length` reply in round 0 is followed by step
    `model-call-0-length` and the second reply is the one used; a second cut is not retried again.

### 7. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: update "Availability
  guard" (backstop on every reply, compares with claims, definite results and `ownStays`;
  `conversation_guest_stays`; `invalid_structured` span value and the warning; `require_parameters`;
  2000-token limit and the one `-length` retry) and add an "Issue #215" line under "Testing"; add
  this spec to its list of specs.
- `supabase/app_docs/booking-schema.md`: add `public.conversation_guest_stays()` (who may call it,
  what it returns).
- `docs/conditional-docs.md`: extend the existing availability-guard condition of
  `tenant-agent-availability-quote.md` with `conversation_guest_stays`; no new doc file.

### 8. Validation

- Run every command in `Validation Commands` and fix any failure without weakening a rule, a type, a
  policy or a test. Check for em-dashes with `yarn check:em-dash`.

No browser coverage: the change is confined to `guest-communication-agent` (a webhook service the
profile says ADW never starts) and `supabase/`; neither has a browser surface, and E2E is `none`.

## Test Coverage

- Unit (Vitest, `availability-guard.unit.test.ts`): the item 1 reply ("11 to 14 January" next to a
  claimed refusal) returns `check` (sent today), a refusal with its claim left out, the 365-days
  answer and a booked guest's "Cancellation is free" next to their own dates all `send` (all `check`
  today), plus the four item 4 phrasings pinned. Catches the guard trusting claims over the reply's
  own ranges and re-checking facts the run already has.
- Unit (`guest-reply.unit.test.ts`): end-to-end guard flow with memoized steps: no guard check or
  regeneration for the booked guest and the 365-days answer, the item 1 range checked and held or
  sent, the `[guest-reply] reply without structured data` warning, the one `-length` retry.
- Unit (`prompt.unit.test.ts`, `reply-tool.unit.test.ts`): the exact "List EVERY stay ..." rule in
  both texts; a missing `availability_claims` reads as `[]`.
- Unit (`tests/lib/openrouter.unit.test.ts`): `provider.require_parameters: true` in the request
  body; (`reply-model.unit.test.ts`): 2000 output tokens and `truncated` on `length`.
- Unit (`agent-db.unit.test.ts`): `guestStays()` mapping and fail-closed errors.
- pgTAP (`supabase/tests/conversation_guest_stays.test.sql`): the RPC returns only the confirmed
  stays of the token conversation's guest on its unit, nothing across tenants, 42501 for non-agent
  callers (the design rule for new database access).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn workspace guest-communication-agent vitest run tests/tenant-agent/availability-guard.unit.test.ts tests/tenant-agent/reply-tool.unit.test.ts tests/lib/openrouter.unit.test.ts`: reproduce first (the new cases fail on the unfixed code), then pass after the fix.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent`: types of `GuardInput`, `GuardStepResult`, `GeneratedReply`, `AgentStore`.
- `yarn turbo run lint --filter=./apps/guest-communication-agent`: lint.
- `yarn prettier --check .`: format.
- `yarn knip`: no unused export (the new log constant and helpers are used by tests and code).
- `yarn check:em-dash`: no em-dash in any tracked file, this spec included.
- `yarn turbo run test --filter=./apps/guest-communication-agent`: every unit test, including the offline eval smoke test; integration tests run when the local stack is up.
- `yarn turbo run build --filter=./apps/guest-communication-agent`: build.
- `yarn supabase start`: local stack (idempotent), needed because `supabase/` changed.
- `yarn supabase db reset`: rebuild the local database from `supabase/migrations/` with the new migration.
- `yarn supabase test db`: every pgTAP file, including `conversation_guest_stays.test.sql`.

## Notes

- No new dependency.
- The availability-word gate of the backstop is kept: without it every reply naming a full range
  (for example "Check-in 3 February, check-out 6 February 2027 from 15:00", the existing "sends a
  range with no availability word" test) would trigger a server-side check and a paid regeneration.
  The issue allows removing it only if tests show it is not needed; they show it is.
- Accepted by the issue's rule ("has a definite result in this run, do nothing"): a reply whose
  range has a result but whose unclaimed wording contradicts it (claims `[]`, "3 to 6 February is
  available" after `Not available:`) is sent. The defence for that case is item 1 (every statement
  must be claimed, and a claim is compared with its result). Do not add a wording check for it.
- `parseStays` is not extended: "next weekend", "the 8th until the 14th" and "then" stay range-less
  and are covered only by the claim list; the item 4 tests pin exactly that.
- `require_parameters` is set for every OpenRouter request of the shared client (tenant agent,
  legacy agent, judges, embeddings). It only narrows routing to providers that support the sent
  parameters, which is the wanted behaviour for every tool-calling caller.
- The `ownStays` read happens inside the existing `availability-guard` step, so a replay and the
  recheck use the memoized list and no step id changes.
- Commit scopes: `db` for `supabase/`, `guest-communication-agent` for the app; the spec and docs
  with no scope (or one multi-workspace commit with no scope).
