# Bug: Availability guard keys the claim rule on words, regeneration is not told what to claim, no claim value for uncheckable stays, extra claims dropped

## Metadata

issue_number: `230`
adw_id: `3edc38e5`
issue_json: `{"number":230,"title":"Availability guard: key the claim rule on run results not words, tell the regeneration what to claim, cannot_check claim value"}`

## Bug Description

Follow-ups from the owner's review of PR #229 (issue #228). All paths are under
`apps/guest-communication-agent/src/tenant-agent/`. Owner rule: no new wording lists or regex
heuristics; every rule is keyed on facts the run already has.

1. Word gate hides a wrong yes. `decideAvailabilityGuard` (`availability-guard.ts:66-73`) only
   looks at reply ranges named next to a word of `AVAILABILITY_WORD_PATTERN` (`backstopStays`,
   :48-52). After the model's own `check_availability` returned "Not available:" for 3 to 6
   February 2027, the reply "Good news, 3 to 6 February 2027 works, you can book it." with
   `availability_claims: []` has no listed word, so it is sent. Expected: any range the reply names
   that has a non-"Available:" result in this run must be claimed with a matching value, or the
   reply is not sent.
2. Regeneration is blind. On a guard regeneration (`guest-reply.ts:445-478`) the model only sees
   the repeated `check_availability` result, so a correct reply that merely left out its claim is
   often regenerated identically and held after an extra paid call (unclaimed refusal; K6/K16 price
   reply after a guard check; the 365-days answer). Worse, a range that already has a result in this
   run is re-checked by the guard (an extra `availability-guard-<n>` step with the same answer).
   Expected: no re-check for a range that has a result; one fixed server message before
   `model-call-guard` naming the stays to claim.
3. No claim value for an uncheckable stay. The claim enum is `available | not_available`, so the
   natural answer to a too-far or past range ("18 to 21 February 2028 is too far ahead for now")
   can never be claimed with a matching value and always ends in a hold. Expected: a
   `cannot_check` value that matches only an "in the past" or "too far ahead" result for exactly
   those dates.
4. Claims past the tenth are dropped silently. `parseReplyOutput` (`reply-tool.ts:38`) keeps the
   first 10 claims, so an 11th range with no result and no availability word is sent unchecked.
   Expected: a reply with more than 10 claims is held and logged once.

## Problem Statement

The guard's "must be claimed" rule depends on a word list instead of on the run's own
`check_availability` results; the regeneration gets no instruction about which claims are missing
and re-runs checks it already has; the claim enum cannot express the correct answer for a range the
calendar cannot check; and over-long claim lists are truncated instead of held.

## Solution Statement

- `availability-guard.ts`: split the reply's ranges by fact. For every range `parseStays(replyText,
today)` returns (no word gate) that has a result in this run not starting with "Available:", is
  not claimed and is not one of the guest's own stays, the guard requires a claim; these go into a
  new decision field `unclaimed` and are never re-checked. The word gate (`backstopStays`) stays
  only for ranges with no result at all (which still go into `stays` for a server check). The
  decision becomes `{ action: "check"; stays: StayDates[]; unclaimed: StayDates[] }`, returned
  when either list is non-empty. Add the claim match for `cannot_check`
  (result equals `stayErrorText("in_the_past")` or `stayErrorText("too_far_ahead")`). Export a pure
  `claimsReminder(stays)` that builds the fixed text
  `In availability_claims, list these stays with the value from their check: <checkIn> to <checkOut>, ...`.
- `guest-reply.ts`: run `check_availability` only for `decision.stays` (skip the guard call and
  result messages when it is empty), push one `{ role: "system", content: claimsReminder([...stays, ...unclaimed]) }`
  into `messages` before `model-call-guard`, and recheck with `guardChecked: [...stays, ...unclaimed]`.
  `readGuardStep` defaults a stored `check` decision without `unclaimed` to `[]`.
- `reply-tool.ts`: add `cannot_check` to the claim enum and to the `send_reply` description; make
  `parseReplyOutput` return `null` for more than `MAX_CLAIMS` (10) claims, so the reply takes the
  existing null-claims hold path (one `UNSTRUCTURED_REPLY_LOG` inside the memoized step, span value
  `invalid_structured`).
- `prompt.ts`: mention `cannot_check` in the claims sentence.

## Steps to Reproduce

1. `yarn workspace guest-communication-agent vitest run tests/tenant-agent/availability-guard.unit.test.ts`
   after adding the case: `decideAvailabilityGuard({ claims: [], checked: [3-6 Feb 2027], checkedResults: ["Not available: ..."], replyText: "Good news, 3 to 6 February 2027 works, you can book it.", ... })`
   returns `{ action: "send" }` today (expected: a `check` decision with `unclaimed: [3-6 Feb 2027]`).
2. Same with "Good news, 6 to 9 January 2027 works." after a "Not available:" result for 6 to 9
   January 2027: sent today.
3. In `guest-reply.unit.test.ts`, run a turn whose model checks 3 to 6 February 2027 (Not
   available) and answers "Sorry, it is taken from 3 to 6 February 2027." with `[]`: today an
   `availability-guard-0` step re-runs the check and the `model-call-guard` messages contain no
   claim instruction.
4. `parseReplyOutput({ reply, availability_claims: [{ ..., claim: "cannot_check" }] })` returns
   `null` today; with 11 claims it returns the first 10.

## Root Cause Analysis

- `decideAvailabilityGuard` computes `unbacked` only from `backstopStays`, which returns no ranges
  at all unless the normalized reply text matches `AVAILABILITY_WORD_PATTERN`. The run's results map
  is consulted only for ranges that passed the word gate, so a range with a "Not available:" result
  phrased with an unlisted word ("works", "you can book it") is never compared with that result.
- When an unclaimed range already has a non-Available result, the guard still puts it in `stays`,
  so `guest-reply.ts` re-runs `check_availability` and appends the same result; the regeneration
  gets nothing that says the problem is the missing claim.
- The claim schema `z.enum(["available", "not_available"])` has no value that any of the two error
  results (`in_the_past`, `too_far_ahead`) can match, and the matching code only knows the two
  prefixes.
- `parseReplyOutput` slices to `MAX_CLAIMS` instead of rejecting, by design of #228; the dropped
  ranges then fall back to the word-gated backstop, which misses unworded ranges.

## Relevant Files

Use these files to fix the bug:

- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts` - the guard decision; word gate, results map, recheck rule, claim matching. Main change.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - runs the guard step, the guard's `check_availability` calls, `model-call-guard` and the recheck (:400-480); `readGuardStep` for stored old shapes.
- `apps/guest-communication-agent/src/tenant-agent/reply-tool.ts` - claim schema, `MAX_CLAIMS`, `send_reply` description, `parseReplyOutput`.
- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts` - calls `parseReplyOutput`; a `null` becomes `availabilityClaims: null` (no change needed, read to confirm the hold path).
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts` - `AVAILABLE_PREFIX`, `NOT_AVAILABLE_PREFIX`, `stayErrorText`, `isDefiniteAvailability` (no change, imported by the guard).
- `apps/guest-communication-agent/src/tenant-agent/stay-text.ts` - `parseStays`, `normalizeText` (no change).
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - the claims sentence (:89).
- `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts` - guard unit tests; existing `check` expectations gain `unclaimed`.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` - run-level tests of the guard check, regeneration and hold (:600-1330).
- `apps/guest-communication-agent/tests/tenant-agent/reply-tool.unit.test.ts` - `parseReplyOutput` and description tests.
- `apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts` - asserts the claims sentence (:105).
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - the "Availability guard" section documents the decision shape, `MAX_CLAIMS` truncation and the backstop; must be updated (conditional-docs entry: "When changing the availability guard ...").
- `apps/guest-communication-agent/AGENTS.md` - workspace rules (comments only for landmines, no narrative comments).
- `docs/conditional-docs.md` - index; the existing entry for `tenant-agent-availability-quote.md` already covers this change.
- `docs/design/multi-tenant.md` - D5/D7 availability decisions (context only).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Claim schema, `cannot_check` and the 10-claim hold (`reply-tool.ts`)

- Change the claim enum to `z.enum(["available", "not_available", "cannot_check"])`.
- In the `send_reply` description, after the `available` / `not_available` sentence, add that a
  stay the calendar cannot check (in the past, or too far ahead) is claimed as `cannot_check`.
  Keep the existing "List EVERY stay ..." sentence verbatim (a test pins it).
- `parseReplyOutput`: return `null` when `parsed.data.availability_claims.length > MAX_CLAIMS`;
  otherwise return the claims unsliced. Replace the comment above `MAX_CLAIMS` with the fact: more
  than 10 claims makes the reply invalid, so it is held instead of fanning out into server-side
  checks. Do not put `.max()` on the schema (it would change the JSON schema sent to providers
  under `require_parameters`).

### 2. Prompt sentence (`prompt.ts`)

- In the claims rule (:89) change "(available or not_available)" to
  "(available, not_available, or cannot_check for dates check_availability says are in the past or too far ahead)".
  Update `prompt.unit.test.ts:105` to the new substring.

### 3. Guard decision keyed on run results (`availability-guard.ts`)

- Import `stayErrorText` from `availability-tool`.
- `GuardDecision`: `{ action: "check"; stays: StayDates[]; unclaimed: StayDates[] }`. `stays`: ranges
  with no result that need a server check; `unclaimed`: ranges named in the reply whose result in
  this run is not "Available:" and that have no claim (never re-checked).
- In `decideAvailabilityGuard`, after `claims === null` and the results map:
  - `named = parseStays(input.replyText, input.today)` (no word gate).
  - `unclaimed = named` filtered to: `results.has(key)`, result does not start with
    `AVAILABLE_PREFIX`, `!claimKeys.has(key)`, `!ownKeys.has(key)`; deduplicate by key.
  - `unbacked = backstopStays(...)` filtered to: `!claimKeys.has(key)`, `!ownKeys.has(key)`,
    `!results.has(key)` (the word gate now only decides about ranges with no result).
  - `toVerify` as today (claims and quoted stays without a result, plus `unbacked`).
  - If `toVerify.size > 0 || unclaimed.length > 0` return
    `{ action: "check", stays: [...toVerify.values()], unclaimed }`.
  - The `guardChecked` rule reuses `named` instead of parsing twice; unchanged otherwise.
  - Claim matching: `available` needs `AVAILABLE_PREFIX`, `not_available` needs
    `NOT_AVAILABLE_PREFIX`, `cannot_check` needs the result to equal `stayErrorText("in_the_past")`
    or `stayErrorText("too_far_ahead")`; anything else escalates.
- Add and export `claimsReminder(stays: StayDates[]): string` returning
  `In availability_claims, list these stays with the value from their check: ${stays.map((s) => `${s.checkIn} to ${s.checkOut}`).join(", ")}.`
  (facts only: dates from the decision, no reply text).
- Rewrite the header comment to the new rule: every named range with a non-Available result in this
  run must be claimed with a matching value; the word list only decides whether a range with no
  result needs a server check; `cannot_check` matches only the past and too-far results.

### 4. Regeneration reuses results and names the missing claims (`guest-reply.ts`)

- `readGuardStep`: when the stored decision is `check` without `unclaimed` (a step stored before
  this change, including the old top-level shape), set `unclaimed: []`.
- In the `guard.decision.action === "check"` branch:
  - Run `runCheckAvailability` only for `guard.decision.stays` (step ids unchanged:
    `availability-guard-<index>`). Push `guardCall` / `guardResult` into `messages` and
    `turnMessages` only when `stays` is non-empty (an assistant message with no parts is invalid).
  - `required = [...guard.decision.stays, ...guard.decision.unclaimed]`. Before
    `modelCall("model-call-guard", "reply", true)`, push
    `{ role: "system", content: claimsReminder(required) }` into `messages` only (not
    `turnMessages`: it is a server instruction for this call, not conversation history).
  - Recheck with `guardChecked: required`. `checkedStays` / `checkedResults` still receive only the
    newly checked `stays` and their values.
  - `values.every(isDefiniteAvailability)` stays the condition (true for an empty list).

### 5. Guard unit tests (`availability-guard.unit.test.ts`)

- Add `unclaimed: []` to every existing `{ action: "check", stays: [...] }` expectation (including
  the shared `expected` const in the backstop describe).
- Change the expectations that relied on re-checking a range that has a result:
  "checks a refusal whose claim was left out after a Not available result",
  "checks the unclaimed too far ahead answer even when the run has the too far result",
  "checks an unclaimed yes over a Not available result (scenario B)",
  "checks an unclaimed refusal next to a claimed range with a matching result",
  "checks an unclaimed range with an %s result", the scenario A recheck
  ("does not send a recheck that repeats the unclaimed suggestion") and the 11-ranges describe
  (Not available 11th): each now returns `{ action: "check", stays: [], unclaimed: [range] }`.
  The 11-ranges describe keeps its "no result" case as `stays: [eleventh], unclaimed: []`; rename
  it to drop "whose first 10 claims are kept".
- New describe "the claim rule is keyed on the run's results (issue #230)":
  - "Good news, 3 to 6 February 2027 works, you can book it." with `claims: []` after
    `NOT_AVAILABLE` returns `{ action: "check", stays: [], unclaimed: [stay] }`; with
    `claimOf(stay, "available")` escalates; with `claimOf(stay, "not_available")` sends.
  - "Good news, 6 to 9 January 2027 works." with `claims: []` after the January "Not available:"
    result returns `check` with `unclaimed: [january]`.
  - The same "works" text with an `AVAILABLE` result and no claim sends; with no result at all it
    sends (no word, no result: the word gate still decides).
  - A guest's own stay named with a Not available result in the run is not required.
- New describe "cannot_check (issue #230)":
  - The 365-days answer ("I can only check availability up to 365 days ahead; 18 to 21 February
    2028 is too far for now.") with `claimOf(far, "cannot_check")` and a `too_far_ahead` result
    sends; likewise an `in_the_past` result.
  - `cannot_check` over an `AVAILABLE` result and over a `NOT_AVAILABLE` result escalates.
  - `cannot_check` for a range with no result returns `check` with `stays: [range]`.
- `claimsReminder([a, b])` equals
  `"In availability_claims, list these stays with the value from their check: 2027-02-03 to 2027-02-06, 2027-01-06 to 2027-01-09."`.

### 6. Reply tool and prompt tests

- `reply-tool.unit.test.ts`: replace "keeps the first 10 of 11 claims" with "rejects 11 claims
  (issue #230)" (`toBeNull()`); keep "accepts 10 claims"; add "accepts a cannot_check claim";
  assert the description contains `cannot_check`.
- `prompt.unit.test.ts`: new substring from task 2.

### 7. Run-level tests (`guest-reply.unit.test.ts`), all with mocked `generateReply` (no paid calls)

- Update the too-far describe (:873): no `availability-guard-0` step, `checkAvailability` called
  once, `model-call-guard` runs; the third `generateReply` call's messages contain
  `{ role: "system", content: claimsReminder([farStay]) }`; a regenerated reply with the same text
  and `[{ ...farStay, claim: "cannot_check" }]` is saved (sent); the same text with `[]` is held.
- Update ":920 regenerates a yes with no claims over a Not available result": no
  `availability-guard-0` step, reminder present, still held.
- New: unclaimed refusal "Sorry, it is taken from 3 to 6 February 2027." with `[]` after a Not
  available check: no `availability-guard-0`, reminder present, regenerated reply claiming
  `not_available` is saved without escalation (3 `generateReply` calls); regenerated `[]` is held.
- New: the K6/K16 shape (quoted stay without a check, `quoteOnlyRounds`): `availability-guard-0`
  runs and the reminder for that stay is in the `model-call-guard` messages.
- New: the system reminder is not in the saved `turn.messages`.
- Update ":1041 holds a regenerated reply that repeats the unclaimed suggestion" if it relied on a
  re-check of a range with a result; the suggested range there has no result, so it is still
  checked; assert the reminder lists it.
- New: a model reply with 11 claims is held: `escalate` called once, `HOLDING_REPLY_TEXT` saved,
  `UNSTRUCTURED_REPLY_LOG` warned exactly once, guard span value `invalid_structured`.
- Keep "accepts an availability-guard step stored in the old shape" and "runs the guard check of an
  old-shape availability-guard step" passing (they cover the `unclaimed` default).

### 8. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`, "Availability
  guard": add #230 to the issue list; document the decision shape (`stays`, `unclaimed`), the
  results-keyed claim rule, the word gate scoped to ranges with no result, `cannot_check`, the
  `claimsReminder` system message (in `messages`, not `turn.messages`), the recheck's
  `guardChecked: [...stays, ...unclaimed]`, and replace the `MAX_CLAIMS` truncation text with the
  hold (`parseReplyOutput` returns `null` above 10 claims). Add this spec to the spec list.
- `docs/conditional-docs.md`: the existing entry already matches; add "or the `cannot_check`
  claim value" to its availability-guard condition.

### 9. Validation

- Run every command in `Validation Commands`. Check `yarn check:em-dash` passes (no em-dash in
  code, tests, docs or this spec).

## Test Coverage

- Vitest unit, `availability-guard.unit.test.ts`: "Good news, 3 to 6 February 2027 works, you can
  book it." and "Good news, 6 to 9 January 2027 works." with `[]` after a Not available result now
  require a claim (today both return `send`); `cannot_check` sends only over a past or too-far
  result for those exact dates and escalates over Available / Not available (today the enum value
  does not exist); `claimsReminder` text.
- Vitest unit, `guest-reply.unit.test.ts`: a range with a result is not re-checked
  (no `availability-guard-0`, today it is), the `model-call-guard` messages carry the claims
  reminder (today absent), the 365-days answer claimed `cannot_check` is sent after regeneration
  (today held), and an 11-claim reply is held with one log (today the first 10 are kept).
- Vitest unit, `reply-tool.unit.test.ts`: 11 claims return `null` (today 10 are returned);
  `cannot_check` parses (today `null`).
- No browser coverage: the change is confined to `guest-communication-agent`, a webhook service
  with no browser surface, which ADW never starts. No pgTAP test: no `supabase/` change.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn workspace guest-communication-agent vitest run tests/tenant-agent/availability-guard.unit.test.ts tests/tenant-agent/reply-tool.unit.test.ts tests/tenant-agent/guest-reply.unit.test.ts tests/tenant-agent/prompt.unit.test.ts` - reproduce before the fix (new tests fail) and confirm after it.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new decision field and enum value type-check everywhere.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint.
- `yarn prettier --check .` - format.
- `yarn knip` - no dead exports (`claimsReminder` is used by `guest-reply.ts`).
- `yarn check:em-dash` - no em-dash in tracked files.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - full unit suite, including the eval smoke test (no paid calls).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - build.

## Notes

- No new dependency.
- Never run `yarn workspace guest-communication-agent eval` (paid) and never start the agent's dev server.
- Own stays stay exempt from the results-keyed rule, matching the existing rule that a reply about
  the guest's own stay is never checked.
- A claim that mismatches its result still escalates directly (no regeneration), as today; only
  missing claims and missing results lead to `model-call-guard`.
- The reminder is a `system` `ModelMessage` in `messages` only. It is rebuilt from the memoized
  `availability-guard` step on replay, so an Inngest replay sends the same messages to the memoized
  `model-call-guard` step.
- The 10-claim hold reuses the null-claims path, so it logs `UNSTRUCTURED_REPLY_LOG` once inside
  the memoized `availability-guard` step (or the `model-call-guard` step for a regeneration) and no
  new log constant is needed.
- To search for an em-dash use `grep -nP "\x{2014}" <file>` on a single file; never a recursive grep.
