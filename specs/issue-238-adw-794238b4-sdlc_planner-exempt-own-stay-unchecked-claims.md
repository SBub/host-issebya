# Bug: Availability guard: a claim on the guest's own stay with no result is still checked and put in the reminder

## Metadata

issue_number: `238`
adw_id: `794238b4`
issue_json: `{"number":238,"title":"tech debt: Gap the spec scoped out (its Notes say so): the own-stay exemption covers the first-pass mismatch lo"}`

## Bug Description

Follow-up raised by the ADW review of PR #237 (issue #236, run `1592d581`), recorded there as
`tech_debt`.

`decideAvailabilityGuard` (`apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`)
exempts the guest's own confirmed stays (`ownKeys`, built from `input.ownStays`) in three places:
the named-range loop (`:96-107`), the first-pass mismatch loop (`:108-116`, issue #236) and the
backstop filter (`:118-121`). It does not exempt them in the `toVerify` loop (`:123-128`):

```ts
for (const stay of [...claims, ...(input.quoted ? input.requested : [])]) {
  if (!results.has(stayKey(stay))) {
    toVerify.set(stayKey(stay), { checkIn: stay.checkIn, checkOut: stay.checkOut });
  }
}
```

Scenario: a booked guest (confirmed stay 3 to 6 February 2027) writes about their stay. The model
skips `check_availability` and replies "Yes, 3 to 6 February 2027 is available." with the claim
`available` for 2027-02-03 to 2027-02-06.

- Actual: the claim has no result in this run, so it enters `toVerify` and the guard returns
  `{ action: "check", stays: [own], unclaimed: [] }`. `guest-reply.ts` (`:477-517`) runs the
  server-side check (`availability-guard-0`), which returns `Not available:` because the calendar
  always shows the guest's own booking as busy, then builds `claimsReminder([...stays, ...unclaimed])`
  and regenerates with "2027-02-03 to 2027-02-06: not available. The reply text must say the same".
  A regenerated "Sorry, 3 to 6 February 2027 is not available" claimed `not_available` matches and
  is sent to the guest who booked those dates. This is the symptom issue #236 fixed, reached
  through the path where the model skipped `check_availability`.
- Expected: same outcome as issue #236 for the checked case. A claim on the guest's own stay is
  never checked server-side and never listed in `claimsReminder`; with no result to match, the
  unchanged final `claims.every(claimMatches)` check escalates and the reply is held for the host.

## Problem Statement

The `toVerify` loop in `decideAvailabilityGuard` sends a claim on one of `ownStays` that has no
result in this run to the server-side check, so the guest's own stay enters `stays`, gets the
calendar's `Not available:` result, and `claimsReminder` tells the model to say the guest's own
booked dates are not available.

## Solution Statement

Option (a) from the issue: in `decideAvailabilityGuard`, leave a claim whose key is in `ownKeys` out
of `toVerify`. Split the loop so the exemption applies to claims only, and `get_quote` inputs
(`requested` when `quoted`) are still checked as before:

```ts
const toVerify = new Map<string, StayDates>();
for (const claim of claims) {
  const key = stayKey(claim);
  if (!results.has(key) && !ownKeys.has(key)) {
    toVerify.set(key, { checkIn: claim.checkIn, checkOut: claim.checkOut });
  }
}
for (const stay of input.quoted ? input.requested : []) {
  const key = stayKey(stay);
  if (!results.has(key)) {
    toVerify.set(key, { checkIn: stay.checkIn, checkOut: stay.checkOut });
  }
}
```

An own-stay claim with no result then reaches the final `claims.every(claimMatches)` check, where
`results.get(key) ?? ""` matches no claim value, so the guard returns `escalate` (held for the
host). This is the same outcome #236 gives an own-stay claim that was checked and does not match:
the guard never asks the model to tell the guest anything about their own stay. When another stay
needs a check or a claim in the same reply, the guard still returns `check` for that stay only,
so `claimsReminder` never lists the own stay; the recheck then escalates because the own-stay
claim still has no result (fail closed).

Why (a) and not (b): (b) would spend a server-side check whose answer is known in advance (the
guest's own booking is always busy) and still has to hold, so it adds a call and code for the same
outcome. Note that the issue's phrase "sent as is" for (a) is not what the code does: with no
result the final match check holds the reply, and that is the intended, fail-closed behaviour,
consistent with #236. A named own stay with no claim stays exempt and is sent, as today.

Update the top-of-file comment and the `stays` comment above `GuardDecision`, and the feature doc.

## Steps to Reproduce

1. In `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts`, call
   `decide("Yes, 20 to 25 January 2027 is available.", { claims: [claimOf(own, "available")], ownStays: [own] })`
   with `own = { checkIn: "2027-01-20", checkOut: "2027-01-25" }`, no `checked` entry, no
   `guardChecked`.
2. On the current code it returns `{ action: "check", stays: [own], unclaimed: [] }`; expected is
   `{ action: "escalate" }`.
3. End to end (`guest-reply.unit.test.ts` harness): `harness({ ...happyState(), availability: notAvailable, guestStays: [{ check_in: stay.checkIn, check_out: stay.checkOut }] })`
   with a first reply `claimsReply("Yes, 3 to 6 February 2027 is available.", [isAvailable])` and
   no `check_availability` round. The current code records an `availability-guard-0` step, a
   `model-call-guard` step and a reminder with "2027-02-03 to 2027-02-06: not available".

## Root Cause Analysis

`ownKeys` was added (issue #215) to the named-range loop and the backstop, and issue #236 added it
to the first-pass mismatch loop. The `toVerify` loop, which predates both, iterates
`[...claims, ...requested]` and only tests `!results.has(key)`; it never consults `ownKeys`. The
#236 spec scoped this path out explicitly (its Notes). Because the calendar reports the guest's own
booking as busy, a server-side check of an own stay always returns `Not available:`;
`guest-reply.ts` pushes it into `checkedStays`/`checkedResults`, puts it in `required` and passes it
to `claimsReminder`, which instructs the model to say the stay is not available.

## Relevant Files

Use these files to fix the bug:

- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts` - the `toVerify` loop in
  `decideAvailabilityGuard` (`:123-128`) is the bug; the top-of-file comment (`:10-20`) and the
  comment above `GuardDecision` (`:22-24`) describe what is checked and what `stays` holds.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - read only: runs the guard
  check of `stays` (`:477-506`), builds `required` and `claimsReminder` (`:508-515`), and the
  recheck (`:520-533`). No change needed.
- `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts` - guard unit
  tests; `decide`, `claimOf`, `stay`, `NOT_AVAILABLE` and the describe "a claim on the guest's own
  stay keeps its exemption (issue #236)" are the model and the place for the new tests.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` - harness tests;
  inside `describe("availability and quote tools")`, the describe "a first reply whose claim does
  not match its result (issue #233)" with the #236 test "holds a yes on the booked guest's own stay
  without a regeneration (issue #236)" (`stay`, `isAvailable`, `notAvailable`, `claimsReply`,
  `reminder`, `memoizingStep`) is the model for the new test.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - feature doc of the
  guard (matched by the `docs/conditional-docs.md` entry "When changing the availability guard
  (`availability-guard.ts` ...), ... the guest's own stays (`ownStays` ...)"); its Exact match
  bullet (`:131-138`), spec list and tests list need the change.
- `specs/issue-236-adw-1592d581-sdlc_planner-keep-guest-own-stay-exemption.md` - the previous fix
  and its Notes that scoped this path out.
- `apps/guest-communication-agent/AGENTS.md` - comment conventions (state facts, no
  changelog-style comments).
- `docs/conditional-docs.md` - documentation index; read to find the feature doc above.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the failing guard unit tests

In `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts`, inside
`describe("decideAvailabilityGuard")`, after the issue #236 describe, add
`describe("a claim on the guest's own stay with no result is never checked (issue #238)", ...)`:

- Fixtures: `own = { checkIn: "2027-01-20", checkOut: "2027-01-25" }`, text
  `"Yes, 20 to 25 January 2027 is available."`, options `{ claims: [claimOf(own, "available")] }`
  (no `checked` entry for `own`).
- `it("holds the claim without a check or a reminder", ...)`:
  `decide(text, { ...options, ownStays: [own] })` equals `{ action: "escalate" }`. Fails on the
  current code (`{ action: "check", stays: [own], unclaimed: [] }`).
- `it("checks the same claim from another guest", ...)`: `decide(text, options)` equals
  `{ action: "check", stays: [own], unclaimed: [] }` (unchanged behaviour).
- `it("checks only the other unchecked claim next to it", ...)`: text
  `"Yes, 20 to 25 January 2027 and 3 to 6 February 2027 are available."`, claims
  `[claimOf(own, "available"), claimOf(stay, "available")]`, `ownStays: [own]`: equals
  `{ action: "check", stays: [stay], unclaimed: [] }`. Then the recheck with
  `checked: [stay]`, `checkedResults: [AVAILABLE]`, `guardChecked: [stay]` equals
  `{ action: "escalate" }` (the own-stay claim still has no result). The first assertion fails on
  the current code (`stays` holds both).

Run `yarn turbo run test --filter=./apps/guest-communication-agent` and confirm the first and third
new tests fail before the fix.

### 2. Add the failing guest-reply harness test

In `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts`, inside
`describe("a first reply whose claim does not match its result (issue #233)")`, after the #236
test, add `it("holds a yes on the booked guest's own stay with no check round and no reminder (issue #238)", ...)`:

- Harness: `h = harness({ ...happyState(), availability: notAvailable, guestStays: [{ check_in: stay.checkIn, check_out: stay.checkOut }] })`.
- `h.generateReply.mockResolvedValueOnce(yes)` (the describe's existing
  `claimsReply("Yes, 3 to 6 February 2027 is available.", [isAvailable])`), no `checkRound()`.
- Expect: no `availability-guard-*` step in `memo`, `memo.has("model-call-guard")` is `false`,
  `h.checkAvailability` not called, `h.generateReply` called once, no call of `h.generateReply`
  whose messages contain a system message starting with "Your reply names these stays" (the
  reminder never lists the own stay), `h.escalate` called once, and `h.saveReply` called with
  `HOLDING_REPLY_TEXT`.

Adapt fixture names to the ones the file actually defines. It fails before the fix (the guard check
runs, `model-call-guard` exists and the reminder lists "2027-02-03 to 2027-02-06: not available").

### 3. Fix the `toVerify` loop

In `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`, replace the
`for (const stay of [...claims, ...(input.quoted ? input.requested : [])])` loop with the two loops
in the Solution Statement: claims skip `ownKeys`, `get_quote` inputs do not. Leave the unbacked
loop, the `guardChecked` check and the final `claims.every(claimMatches)` check unchanged. Do not
touch `claimsReminder` or `guest-reply.ts`.

### 4. Update the comments

- Top-of-file comment: the sentence "claims and quoted stays without a result are checked too"
  becomes, for example, "claims other than the guest's own stays and quoted stays without a result
  are checked too; a claim on the guest's own stay with no result holds". State the fact, no
  history.
- Comment above `GuardDecision`: "stays: ranges with no result in this run, checked server-side"
  gets "never the guest's own stays" added (quoted stays aside, keep it short and true).

### 5. Update the feature doc

In `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`:

- Add `specs/issue-238-adw-794238b4-sdlc_planner-exempt-own-stay-unchecked-claims.md` to the spec
  list after the issue #236 spec.
- In the Exact match bullet, after the #236 sentence, add: a claim on one of `ownStays` with no
  result in this run is not checked either (issue #238): it is left out of `stays`, the final match
  check finds no result and the reply is held, so the guard never checks the guest's own stay or
  lists it in `claimsReminder`. A `get_quote` input is still checked.
- Add an "Issue #238" entry to the tests list naming the new `availability-guard.unit.test.ts`
  describe and the new `guest-reply.unit.test.ts` test.

No `docs/conditional-docs.md` change: the existing entry already covers the guard and `ownStays`.

### 6. Browser coverage

None: the change is confined to `guest-communication-agent`, a webhook service the profile marks as
never started by ADW, with no browser surface. No E2E spec, no screenshots.

### 7. Run the Validation Commands

Run every command below; all must pass. Check that the new tests pass and that no em-dash was
written (`yarn check:em-dash`).

## Test Coverage

- Unit (`*.unit.test.ts`, Vitest): `availability-guard.unit.test.ts` "a claim on the guest's own
  stay with no result is never checked (issue #238)": an `available` claim on the guest's own stay
  with no `checked` entry escalates and never returns `check`; the same claim without `ownStays` is
  checked; next to another unchecked claim only the other stay is in `stays`, and the recheck
  holds. Catches the `toVerify` loop missing the `ownKeys` exemption; the first and third cases
  fail on the current code.
- Unit (`*.unit.test.ts`, Vitest): `guest-reply.unit.test.ts` "holds a yes on the booked guest's
  own stay with no check round and no reminder (issue #238)": the run holds for the host with no
  `availability-guard-*` step, no `model-call-guard` step and no reminder. Catches the end-to-end
  symptom (the guest told their own booked dates are not available); fails on the current code. No
  paid model calls: the harness mocks `generateReply`.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent` - run before the fix to see the
  new tests fail (reproduces the bug), and after it to see them and every existing guard and
  guest-reply test pass.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - types of the changed loops
  and tests.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules.
- `yarn prettier --check .` - formatting of code, tests, doc and spec.
- `yarn knip` - no dead code or unused exports.
- `yarn check:em-dash` - no em-dash in tracked files, spec included.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the workspace still builds.

No database commands: `supabase/` is not changed.

## Notes

- Behaviour change beyond the `available` case: a `not_available` or `cannot_check` claim on the
  guest's own stay with no result now holds instead of being checked and regenerated. That is the
  fail-closed choice and matches the guard never speaking about the guest's own stay.
- Out of scope: a quoted `get_quote` input on the guest's own stay with no result is still checked
  (the issue asks about claims only, and a quote is not covered by the final claim check, so
  exempting it would send an unverified quote). Raise it in the PR if the reviewer wants it handled.
- A named own stay with no claim is unchanged: exempt and sent (`"sends a booked guest's own stay
and checks it for anyone else"`, the harness test "saves a booked guest's reply about their own
  stay without a check or a regeneration").
- No new dependency. No paid model calls (the `eval` suite is not run).
- Commit scope: `guest-communication-agent` for the code, tests and app doc; no scope for the spec.
