# Bug: Availability guard reminder states no results, a wrong claim value is never regenerated, and an 11-claim reply logs as unstructured

## Metadata

issue_number: `233`
adw_id: `3632de91`
issue_json: `{"number":233,"title":"Availability guard: reminder states each result and asks the text to agree; regenerate once on a wrong claim value; separate log for too many claims"}`

## Bug Description

Follow-ups from the owner's review of PR #231 (issue #230). All paths are under
`apps/guest-communication-agent/src/tenant-agent/`. Owner rule: no new wording lists or regex
heuristics; facts only. Issue #232 is merged on this branch's base (`fb89bbf`): the reminder is a
`system` message in the `model-call-guard` call's `messages`, allowed by `allowSystemInMessages`
in `reply-model.ts`. This plan builds on that state and does not move the reminder.

1. `claimsReminder` (`availability-guard.ts:130-134`) only says "In availability_claims, list
   these stays with the value from their check: ...". It never tells the model what the check
   returned. A regenerated reply that keeps "Good news, 3 to 6 February 2027 works, you can book
   it." and only adds a `not_available` claim passes the guard and is sent. Expected: the reminder
   states each stay's result (built from the run's results only) and asks the reply text to say
   the same, for example: "Your reply names these stays. Their check results: 2027-02-03 to
   2027-02-06: not available. The reply text must say the same, and list each one in
   availability_claims with that value (cannot_check for in the past or too far ahead)." The
   ranges the guard checked server-side (`availability-guard-<i>`) appear with their new result.
2. `availability-guard.ts:116-127`: on the first pass, a reply whose claim value does not match its
   result (for example the 365-days answer claimed `not_available` over the too far ahead result)
   escalates at once, while a reply that misses the claim gets one regeneration. Expected: on the
   first pass a mismatched claim is treated like a missing one (one regeneration with the item 1
   reminder, then hold); after the regeneration a mismatch still holds.
3. `reply-tool.ts:37` returns `null` for more than 10 claims, so the run logs
   `[guest-reply] reply without structured data`, the same line as a model that ignored the tool.
   Expected: a separate line `[guest-reply] reply with too many availability claims` with run id,
   model and count; the reply is still held.

## Problem Statement

The guard's regeneration reminder carries no facts, so the model can fix the claim without fixing
the text; the first-pass decision treats a wrong claim value more harshly than a missing claim;
and the too-many-claims case is indistinguishable in logs from a missing structured reply.

## Solution Statement

- `claimsReminder` takes the stays plus the run's checked stays and results, and states each
  stay's result as a fact label derived from the result text prefix (`available`, `not available`,
  `in the past`, `too far ahead`). No wording list over guest or reply text.
- In `guest-reply.ts`, push the guard's checked stays and values into `checkedStays` /
  `checkedResults` before building the reminder, so guard-checked ranges are stated with their new
  result.
- In `decideAvailabilityGuard`, on the first pass (`guardChecked === undefined`) add every claim
  whose run result exists and does not match to the `unclaimed` list of a `check` decision (no
  re-check, the result is already known). On the recheck the existing end-of-function comparison
  still escalates on any mismatch.
- In `reply-tool.ts`, export a helper that returns the claim count of an otherwise valid
  `send_reply` input with more than `MAX_CLAIMS` claims; `reply-model.ts` sets a new optional
  `tooManyClaims` field on `GeneratedReply`; `guest-reply.ts` logs the new line instead of
  `UNSTRUCTURED_REPLY_LOG` when that field is set. `availabilityClaims` stays `null`, so the hold
  and the `invalid_structured` span value are unchanged.

## Steps to Reproduce

1. Item 1: in `tests/tenant-agent/guest-reply.unit.test.ts`, run a turn with `availability:
notAvailable`, a first reply "Good news, 3 to 6 February 2027 works, you can book it." with `[]`
   claims, and a regenerated reply with the same text and `[isNotAvailable]`. The reminder in
   `h.generateReply.mock.calls[2][1]` says nothing about "not available".
2. Item 2: `decideAvailabilityGuard` with `checked: [far]`, `checkedResults:
[stayErrorText("too_far_ahead")]`, `claims: [claimOf(far, "not_available")]` and no
   `guardChecked` returns `{ action: "escalate" }` instead of `check` with `unclaimed: [far]`.
3. Item 3: a `send_reply` call with 11 valid claims logs `UNSTRUCTURED_REPLY_LOG`
   (`guest-reply.unit.test.ts` "holds a reply with 11 claims and logs it once (issue #230)").

## Root Cause Analysis

1. `claimsReminder(stays)` receives only dates, so it cannot state results. In `guest-reply.ts`
   the guard values are also appended to `checkedResults` only after the regeneration call.
2. `decideAvailabilityGuard` collects `unclaimed` only for named ranges with no claim; the claim
   value comparison runs last and returns `escalate` regardless of pass, because it does not look
   at `guardChecked`.
3. `parseReplyOutput` collapses "too many claims" into the same `null` as a schema failure, and
   `GeneratedReply` has no field to carry the reason to `guest-reply.ts`, which logs one line for
   every `null`.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`: conventions (comments only
  for landmines, no narrative comments, Yarn only, no em-dash).
- `docs/design/multi-tenant.md`: background only; no decision changes.
- `docs/conditional-docs.md`: the matching entries are
  `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` (availability guard,
  structured claims, structured-data warning) and
  `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` (guest-reply flow).
- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`: `decideAvailabilityGuard`
  (item 2) and `claimsReminder` (item 1).
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`: builds the reminder at the
  guard regeneration (lines ~495-516), logs `UNSTRUCTURED_REPLY_LOG` in `modelStep` (~337) and
  `decideGuard` (~424); new log constant goes next to `UNSTRUCTURED_REPLY_LOG` (~72).
- `apps/guest-communication-agent/src/tenant-agent/reply-tool.ts`: `MAX_CLAIMS`, `parseReplyOutput`
  (item 3).
- `apps/guest-communication-agent/src/tenant-agent/reply-model.ts`: `GeneratedReply` and the
  `send_reply` parsing (~95-99) (item 3).
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts`: `AVAILABLE_PREFIX`,
  `NOT_AVAILABLE_PREFIX`, `stayErrorText`, the facts the reminder labels come from (read only).
- `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts`,
  `guest-reply.unit.test.ts`, `reply-tool.unit.test.ts`, `reply-model.unit.test.ts`: tests to add
  and update.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` and
  `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`: describe the reminder,
  the first-pass decision and the structured-data warning; update them.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. `claimsReminder` states each result (`availability-guard.ts`)

- Change the signature to `claimsReminder(stays: StayDates[], checked: StayDates[],
checkedResults: string[]): string`. Build a `stayKey -> result` map from `checked` /
  `checkedResults` (same as in `decideAvailabilityGuard`; extract a small shared
  `resultsByStay(checked, checkedResults)` helper and use it in both places).
- Add a private `resultLabel(result: string): string`: `AVAILABLE_PREFIX` -> `available`,
  `NOT_AVAILABLE_PREFIX` -> `not available`, `stayErrorText("in_the_past")` -> `in the past`,
  `stayErrorText("too_far_ahead")` -> `too far ahead`, anything else (unreachable: every reminder
  stay has a definite result) -> `cannot be confirmed`. It reads only the tool's own result text,
  never guest or reply text.
- Return exactly:
  `Your reply names these stays. Their check results: <checkIn> to <checkOut>: <label>; <checkIn> to <checkOut>: <label>. The reply text must say the same, and list each one in availability_claims with that value (cannot_check for in the past or too far ahead).`
  (entries joined with `"; "`).
- Update the file's top comment: the reminder states each stay's result and asks the text to
  agree; the guard still reads claims, not text.

### 2. Regenerate once on a first-pass claim mismatch (`availability-guard.ts`)

- Extract the switch at the end into `claimMatches(claim: AvailabilityClaim, result: string):
boolean` (same logic).
- After `unclaimedByKey` is filled and before `const unclaimed = ...`: when
  `input.guardChecked === undefined`, for each claim whose `results.get(stayKey(claim))` is
  defined and `!claimMatches(claim, result)`, add `{ checkIn, checkOut }` to `unclaimedByKey`.
  Claims with no result keep going to `toVerify` (checked server-side) as today.
- Leave the recheck path unchanged: with `guardChecked` set, the final comparison escalates on any
  mismatch.
- Update the `GuardDecision` comment: `unclaimed` is named ranges whose result is not
  `Available:` and have no claim, plus, on the first pass, claims whose value does not match their
  result; never re-checked. Keep the field name so memoized `availability-guard` steps still read.

### 3. Feed the new reminder in `guest-reply.ts`

- In the `values.every(isDefiniteAvailability)` branch, move `checkedStays.push(...guard.decision.stays)`
  and `checkedResults.push(...values)` above the reminder, then push
  `{ role: "system", content: claimsReminder(required, checkedStays, checkedResults) }`. Everything
  stays pure and built from memoized values, so a replay builds the same messages.

### 4. Separate log for too many claims

- `reply-tool.ts`: add `export function tooManyClaimsCount(input: unknown): number | null` that
  returns `availability_claims.length` when `replyOutputSchema.safeParse(input)` succeeds and the
  length exceeds `MAX_CLAIMS`, else `null`. `parseReplyOutput` is unchanged.
- `reply-model.ts`: add `tooManyClaims?: number` to `GeneratedReply` with a one-line comment (the
  claim count of a `send_reply` call rejected only for listing more than `MAX_CLAIMS`). In the
  `parsed === null` branch set `tooManyClaims` from `tooManyClaimsCount(replyCall.input)` when it
  is not `null` (skip it when `replyCall.invalid === true`). Old memoized replies lack the field
  and read as before.
- `guest-reply.ts`: add `export const TOO_MANY_CLAIMS_LOG = "[guest-reply] reply with too many availability claims";`
  next to `UNSTRUCTURED_REPLY_LOG`, and a local `warnInvalidStructured(reply: GeneratedReply)` that
  logs `console.warn(TOO_MANY_CLAIMS_LOG, { runId, model: reply.model, count: reply.tooManyClaims })`
  when `reply.tooManyClaims !== undefined`, otherwise
  `console.warn(UNSTRUCTURED_REPLY_LOG, { runId, model: reply.model })`. Use it at both log sites
  (`modelStep`'s `callModel` and `decideGuard`, which uses `last`). The hold and the
  `invalid_structured` span value stay as they are.

### 5. Unit tests: `availability-guard.unit.test.ts`

- Replace "claimsReminder names each stay to claim" with cases asserting the exact text for a
  `Not available:` result (`2027-02-03 to 2027-02-06: not available`), an `Available:` result
  (`available`), a too far ahead result (`too far ahead`), an in the past result, and two stays
  joined with `"; "`.
- Add "regenerates once on a first-pass claim that does not match its result (issue #233)": the
  365-days case (`checked: [far]`, too far ahead result, claim `not_available`) returns
  `{ action: "check", stays: [], unclaimed: [far] }`; the same with `guardChecked: [far]` returns
  `{ action: "escalate" }`.
- Update the existing first-pass mismatch expectations that move from `escalate` to `check` with
  `unclaimed: [<range>]`: "fault 3: holds a wrong no against an Available result", "never allows a
  yes over a busy range", "holds a yes after a too far ahead result", the `it.each` at ~461 (the
  wrong-claim halves), the case at ~537 and the `it.each` at ~587. For each, keep the hold
  assertion by adding the same input with `guardChecked: [<range>]` expecting `escalate`. Do not
  weaken any other expectation; run the suite and touch only tests whose first-pass mismatch
  expectation changes.

### 6. Unit tests: `guest-reply.unit.test.ts`

- Update every `claimsReminder([...])` expectation to the new signature with the run's checked
  stays and results (or assert the literal text), and the `not.toContain("In availability_claims,
list these")` check to `not.toContain("Their check results")`.
- Add "states the guard check's result in the reminder (issue #233)": a quote without a check, the
  guard checks the stay (`availability-guard-0`, `notAvailable`), and the `model-call-guard`
  messages contain a system message including `2027-02-03 to 2027-02-06: not available`.
- Add "sends a regenerated reply that keeps the wrong text with a matching claim (issue #233,
  known limit)": `availability: notAvailable`, a `checkRound()`, a first reply "Good news, 3 to 6
  February 2027 works, you can book it." with `[]` claims, then the same text with
  `[isNotAvailable]`; expect three model calls and `saveReply` with that text. A comment states
  the pinned limit: the guard reads claims, not text.
- Add "regenerates once on a first reply whose claim does not match its result (issue #233)":
  first reply claims the checked stay `available` over `Not available:`; expect
  `model-call-guard`, no `availability-guard-<i>` step, the reminder with `not available`, the
  corrected regenerated reply saved; and a second case where the regenerated reply keeps the wrong
  value and is held (`HOLDING_REPLY_TEXT`, `escalate` called once).
- Update any existing guest-reply test that expected an immediate hold (no `model-call-guard`) for
  a first-pass claim mismatch: it now has one regeneration; give it a third mocked reply and keep
  the hold assertion.
- Change "holds a reply with 11 claims and logs it once (issue #230)" to use
  `{ ...claimsReply(text, null), tooManyClaims: 11 }`, assert
  `[TOO_MANY_CLAIMS_LOG, { runId: RUN_ID, model: "test-model", count: 11 }]` exactly once and no
  `UNSTRUCTURED_REPLY_LOG`, and keep the hold, no guard call and `invalid_structured` assertions.

### 7. Unit tests: `reply-tool.unit.test.ts` and `reply-model.unit.test.ts`

- `reply-tool`: `tooManyClaimsCount` returns 11 for 11 valid claims, `null` for 10, `null` for an
  invalid object.
- `reply-model`: a `send_reply` call with 11 valid claims returns `availabilityClaims: null` and
  `tooManyClaims: 11`; a valid call has no `tooManyClaims`.

### 8. Documentation

- `app_docs/tenant-agent-availability-quote.md`: update the `claimsReminder` description (~185) to
  the new text, the first-pass rule (a mismatched claim gets one regeneration, the recheck holds),
  the structured-data warning section (~141) with `TOO_MANY_CLAIMS_LOG`, and append an "Issue
  #233" line to the tests list naming the new tests and the pinned known limit.
- `app_docs/tenant-agent-guest-reply.md`: adjust the guard summary (~56-59) for the first-pass
  mismatch regeneration.
- No new doc, so `docs/conditional-docs.md` needs no new entry; extend the existing
  availability-guard condition with "or the too-many-claims log" if it reads cleaner.

### 9. Browser coverage

- None: the change is confined to `guest-communication-agent`, a webhook service with no browser
  surface (ADW never starts it), and E2E is `none`.

### 10. Run the Validation Commands

## Test Coverage

Vitest `*.unit.test.ts` in `apps/guest-communication-agent/tests/tenant-agent/`, no paid model
calls (the model is mocked):

- `availability-guard.unit.test.ts`: the reminder text for not available, available, too far
  ahead and in the past (fails today: the reminder states no result); a first-pass mismatched
  claim returns `check` with it in `unclaimed` and the recheck escalates (fails today: escalates at
  once).
- `guest-reply.unit.test.ts`: a first reply with a wrong claim value is regenerated once and held
  if still wrong; the guard-checked range's new result is in the reminder; a regenerated reply that
  keeps the wrong text with a matching claim is sent (pins the known limit); an 11-claim reply logs
  `TOO_MANY_CLAIMS_LOG` with the count and is held (fails today: logs `UNSTRUCTURED_REPLY_LOG`).
- `reply-tool.unit.test.ts` / `reply-model.unit.test.ts`: `tooManyClaimsCount` and the
  `tooManyClaims` field.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent` before the change with the new
  tests added: the issue #233 tests fail (reproduces the bug); after the change all pass.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent`: the new `claimsReminder`
  signature and `GeneratedReply` field compile everywhere.
- `yarn turbo run lint --filter=./apps/guest-communication-agent`: lint rules.
- `yarn prettier --check .`: formatting.
- `yarn knip`: `tooManyClaimsCount` and `TOO_MANY_CLAIMS_LOG` are used, nothing left dead.
- `yarn check:em-dash`: no em-dash in tracked files, this spec included.
- `yarn turbo run test --filter=./apps/guest-communication-agent`: unit tests (integration tests
  skip without the local stack; `supabase/` is untouched, so no database tests are needed).
- `yarn turbo run build --filter=./apps/guest-communication-agent`: the workspace builds.

## Notes

- No new dependency. No `supabase/` change, no migration.
- Known limit, pinned by a test on purpose: the guard compares claims with results, never the
  reply text with results; the stronger reminder only asks the model to make the text agree.
- `unclaimed` keeps its name so `availability-guard` steps memoized before this change still read
  (`readDecision`); the new `tooManyClaims` field is optional for the same reason with memoized
  model-call steps.
- Never run `yarn workspace guest-communication-agent eval` (paid) or a dev server.
- Commits: `fix(guest-communication-agent): ...`; the spec commit has no scope.
