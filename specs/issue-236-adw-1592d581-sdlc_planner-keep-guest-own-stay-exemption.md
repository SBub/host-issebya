# Bug: Availability guard: keep the guest's-own-stay exemption in the mismatch rule

## Metadata

issue_number: `236`
adw_id: `1592d581`
issue_json: `{"number":236,"title":"Availability guard: keep the guest's-own-stay exemption in the mismatch rule"}`

## Bug Description

Follow-up from the owner's review of PR #235 (issue #233). PR #235 added a first-pass mismatch
loop to `decideAvailabilityGuard` (`apps/guest-communication-agent/src/tenant-agent/availability-guard.ts:108-115`):
on the first pass (no `guardChecked`), every claim whose value does not match its
`check_availability` result in this run is put into `unclaimed`, which makes `guest-reply.ts`
regenerate the reply once with `claimsReminder`, a system message that states each stay's result
and says "The reply text must say the same".

The named-range loop just above it (`:96-107`) skips the guest's own confirmed stays (`ownKeys`),
and so does the backstop (`:117-120`). The new mismatch loop does not.

Scenario: a booked guest asks about their stay 20 to 25 January 2027. The model calls
`check_availability`, which returns "Not available:" (the calendar shows the guest's own
booking), and the model claims `available` for 2027-01-20 to 2027-01-25.

- Expected (behaviour before #235): the claim does not match, the guard returns `escalate` from its
  final `claims.every(claimMatches)` check, and the reply is held for the host.
- Actual (since #235): the mismatch loop puts the own stay into `unclaimed`, the guard returns
  `check`, the reply is regenerated with "2027-01-20 to 2027-01-25: not available. The reply text
  must say the same", and a reply such as "Sorry, 20 to 25 January 2027 is not available" claimed
  `not_available` matches its result and is sent to the guest who booked those dates.

## Problem Statement

The first-pass mismatch rule in `decideAvailabilityGuard` treats a claim on the guest's own
confirmed stay like any other claim, so the guard asks the model to tell the guest their own booked
dates are not available, and `claimsReminder` lists the guest's own stay.

## Solution Statement

In the mismatch loop, skip a claim whose key is in `ownKeys`, the same exemption the named-range
loop and the backstop already apply. A mismatched claim on the guest's own stay then falls through
to the unchanged final `claims.every(claimMatches)` check and escalates (held for the host), the
pre-#235 behaviour. Because `unclaimed` no longer carries an own stay from this loop (and the
named-range loop already excluded them), `claimsReminder`, which `guest-reply.ts` builds from
`[...stays, ...unclaimed]`, never lists it on this path. The same claim from a guest with no such
stay (`ownStays: []`) still regenerates, exactly as #235 intended. Update the comment above
`GuardDecision` to say own stays are exempt, and the feature doc.

## Steps to Reproduce

1. In `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts`, call
   `decideAvailabilityGuard` with
   `own = { checkIn: "2027-01-20", checkOut: "2027-01-25" }`,
   `claims: [{ ...own, claim: "available" }]`, `checked: [own]`,
   `checkedResults: [<"Not available: check-in 2027-01-20, check-out 2027-01-25 ...">]`,
   `ownStays: [own]`, `replyText: "Yes, 20 to 25 January 2027 is available."`, no `guardChecked`.
2. On the current code it returns `{ action: "check", stays: [], unclaimed: [own] }`; the expected
   result is `{ action: "escalate" }`.
3. End to end (`guest-reply.unit.test.ts` harness): the same run with `guestStays` set to the own
   stay records a `model-call-guard` step and a reminder containing
   "2027-01-20 to 2027-01-25: not available", and saves the regenerated reply instead of holding.

## Root Cause Analysis

`decideAvailabilityGuard` computes `ownKeys` and applies it in two places: the named-range loop
(`!ownKeys.has(key)`, `:103`) and the backstop filter (`:119`). The mismatch loop added in #235
(`:108-115`) iterates `claims` and only tests `result !== undefined && !claimMatches(claim, result)`;
it never consults `ownKeys`. Since the calendar always reports the guest's own booking as busy, an
own stay checked in the run always has a "Not available:" result, so any `available` claim on it is
a "mismatch" and is pushed into `unclaimed`. `guest-reply.ts` (`:508-515`) then puts it in
`required` and in `claimsReminder`, whose text instructs the model to say the stay is not
available. Before #235 there was no first-pass mismatch path: such a claim reached the final
`matches` check and escalated.

## Relevant Files

Use these files to fix the bug:

- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts` - `decideAvailabilityGuard`'s
  first-pass mismatch loop (`:108-115`) is the bug; the comment above `GuardDecision` (`:22-24`)
  describes what `unclaimed` holds.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - read only: builds `required`
  from `stays` and `unclaimed` (`:508`) and passes it to `claimsReminder` (`:514`); shows the
  regeneration path. No change needed.
- `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts` - unit tests
  of the guard; has `decide`, `claimOf`, and the "regenerates once on a first-pass claim that does
  not match its result (issue #233)" test to model the new test on.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` - harness tests of
  the run; "saves a booked guest's reply about their own stay without a check or a regeneration"
  (`guestStays`) and "a first reply whose claim does not match its result (issue #233)"
  (`mismatchRun`, `checkRound`, `claimsReply`, `reminder`) are the models for the end-to-end test.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - feature doc of the
  guard (matched by the `docs/conditional-docs.md` entry "When changing the availability guard
  (`availability-guard.ts` ...), the guest's own stays (`ownStays` ...)"); its Exact match bullet
  and test list describe the #233 mismatch rule and need the exemption added.
- `apps/guest-communication-agent/AGENTS.md` - comment conventions (state facts, no changelog-style
  comments).
- `docs/conditional-docs.md` - documentation index; read to find the feature doc above.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add the failing guard unit tests

In `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts`, add a
`describe("a claim on the guest's own stay keeps its exemption (issue #236)", ...)` block inside
`describe("decideAvailabilityGuard")`, after the issue #233 regeneration test:

- Fixtures: `own = { checkIn: "2027-01-20", checkOut: "2027-01-25" }`, a `Not available:` result
  string for exactly those dates in the same shape as `NOT_AVAILABLE` (for example
  "Not available: check-in 2027-01-20, check-out 2027-01-25 (5 nights). Busy nights: 2027-01-20 to
  2027-01-24 (free again from 2027-01-25). Tell the guest these dates are taken and suggest other
  dates."), text `"Yes, 20 to 25 January 2027 is available."`, options
  `{ claims: [claimOf(own, "available")], checked: [own], checkedResults: [ownTaken] }`.
- `it("holds a yes on the guest's own stay and never regenerates", ...)`:
  `decide(text, { ...options, ownStays: [own] })` equals `{ action: "escalate" }` (fails on the
  current code, which returns `check` with `unclaimed: [own]`).
- `it("regenerates the same claim from another guest", ...)`: `decide(text, options)` equals
  `{ action: "check", stays: [], unclaimed: [own] }`, and with `guardChecked: [own]` equals
  `{ action: "escalate" }`.
- `it("never lists the own stay next to another mismatched claim", ...)`: add the existing `stay`
  (3 to 6 February 2027) with `NOT_AVAILABLE` and claim `available` for both, text naming both
  ranges; with `ownStays: [own]` the decision equals `{ action: "check", stays: [], unclaimed: [stay] }`
  (the own stay is not in `unclaimed`, so `claimsReminder` never receives it). Fails on the current
  code (`unclaimed` holds both).

Run `yarn turbo run test --filter=./apps/guest-communication-agent` and confirm the first and third
new tests fail before the fix.

### 2. Add the failing guest-reply harness test

In `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts`, inside or next to
`describe("a first reply whose claim does not match its result (issue #233)")`, add
`it("holds a yes on the booked guest's own stay without a regeneration (issue #236)", ...)`:

- Harness: `harness({ ...happyState(), availability: notAvailable, guestStays: [{ check_in: "2027-02-03", check_out: "2027-02-06" }] })`
  (the own stay equals the stay `checkRound()` checks and `isAvailable` claims).
- `h.generateReply.mockResolvedValueOnce(checkRound()).mockResolvedValueOnce(yes)`, where `yes` is
  the describe's existing `claimsReply("Yes, 3 to 6 February 2027 is available.", [isAvailable])`.
- Expect: `memo.has("model-call-guard")` is `false`, `h.generateReply` called twice, no
  `availability-guard-*` step, `h.escalate` called once, and `h.saveReply` called with
  `HOLDING_REPLY_TEXT`.

Adapt fixture names to the ones the file actually defines (`happyState`, `notAvailable`,
`checkRound`, `claimsReply`, `isAvailable`, `memoizingStep`). It fails before the fix
(`model-call-guard` exists and the reminder is sent).

### 3. Fix the mismatch loop

In `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`, change the first-pass
loop to skip the guest's own stays:

```ts
if (input.guardChecked === undefined) {
  for (const claim of claims) {
    const key = stayKey(claim);
    const result = results.get(key);
    if (result !== undefined && !ownKeys.has(key) && !claimMatches(claim, result)) {
      unclaimedByKey.set(key, { checkIn: claim.checkIn, checkOut: claim.checkOut });
    }
  }
}
```

Leave the final `claims.every(claimMatches)` check unchanged: it is what holds the own-stay
mismatch. Do not touch `claimsReminder` or `guest-reply.ts`.

### 4. Update the comments

- In the comment above `GuardDecision`, change "plus, on the first pass, claims whose value does not
  match their result" to say these exclude the guest's own stays (for example "plus, on the first
  pass, claims other than the guest's own stays whose value does not match their result").
- In the top-of-file comment, add that a mismatched claim on the guest's own stay is never
  regenerated and holds. State the fact, no history.

### 5. Update the feature doc

In `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`:

- Add `specs/issue-236-adw-1592d581-sdlc_planner-keep-guest-own-stay-exemption.md` to the spec list
  after the issue #233 spec.
- In the Exact match bullet, after the #233 sentence, add that a claim on one of `ownStays` is
  never added to `unclaimed` (issue #236): a mismatch there escalates on the first pass, so
  `claimsReminder` never lists the guest's own stay.
- Add an "Issue #236" entry to the tests list naming the new `availability-guard.unit.test.ts`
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
  stay keeps its exemption (issue #236)": a `available` claim on the guest's own stay over a
  `Not available:` result escalates on the first pass and never returns `check`; the same claim
  without `ownStays` regenerates; next to another mismatched claim only the other stay is in
  `unclaimed`. Catches the mismatch loop dropping the `ownKeys` exemption; the first and third
  cases fail on the current code.
- Unit (`*.unit.test.ts`, Vitest): `guest-reply.unit.test.ts` "holds a yes on the booked guest's
  own stay without a regeneration (issue #236)": the run holds for the host with no
  `model-call-guard` step and no reminder. Catches the end-to-end symptom (the "not available"
  reply sent to the guest who booked); fails on the current code. No paid model calls: the harness
  mocks `generateReply`.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent` - run before the fix to see the
  new tests fail (reproduces the bug), and after it to see them and every existing guard test pass.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - types of the changed loop
  and tests.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules.
- `yarn prettier --check .` - formatting of code, tests, doc and spec.
- `yarn knip` - no dead code or unused exports.
- `yarn check:em-dash` - no em-dash in tracked files, spec included.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the workspace still builds.

No database commands: `supabase/` is not changed.

## Notes

- Scope is the issue's: the first-pass mismatch loop only. A claim on the guest's own stay that has
  no result in this run is still checked server-side through `toVerify` (claims without a result),
  and that stay then enters `stays` and the reminder; this path is unchanged by #235 and by this
  fix, so it is left as is. Mention it in the PR if the reviewer wants it handled in a follow-up.
- A claim `not_available` on the guest's own stay over its `Not available:` result still matches
  and is sent, as before #235.
- No new dependency. No paid model calls (the `eval` suite is not run).
- Commit scope: `guest-communication-agent` for the code, tests and app doc; no scope for the spec.
