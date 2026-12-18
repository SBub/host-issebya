# Chore: Scope the availability guard's stay gate to the last 10 guest messages

## Metadata

issue_number: `188`
adw_id: `8b5e11d9`
issue_json: `{"number":188,"title":"tech debt: The spec says the untied-claim hold applies only when one of the last 10 guest messages (guestTexts.","body":"Raised by the ADW review of https://github.com/SBub/host-issebya/pull/187 (run a3697cd4), which merged with this finding recorded as tech_debt rather than blocker. aboutStay in apps/guest-communication-agent/src/tenant-agent/availability-guard.ts scans every guest message the thread loader returns (THREAD_LIMIT = 20) instead of guestTexts.slice(0, GUEST_HISTORY) as the spec of issue #183 says. Pick one behaviour and pin it with a test (11-element guestTexts whose only stay message is the oldest, a claim with nothing checked). Original issue: #183"}`

## Chore Description

The availability guard (`apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`)
holds a stay claim made with nothing checked only when the conversation is about a stay
(`aboutStay`). The spec of issue #183
(`specs/issue-183-adw-a3697cd4-sdlc_planner-scope-availability-guard-to-stays.md`, Solution step 2
and task step 3) says the gate looks at the last 10 guest messages (`guestTexts.slice(0,
GUEST_HISTORY)`), but the merged code scans every guest message the thread loader returns
(`THREAD_LIMIT = 20` in `src/tenant-agent/agent-db.ts`), and the code comment plus the app doc call
that deliberate. Effect: in a long thread where the guest wrote "book" or a date more than 10
messages ago, "Two beach umbrellas are available in the hall cupboard." is held and escalated,
although issue #183 item 1 says such a reply is sent. No test pins either behaviour.

Decision: **Option 1, follow the spec.** `aboutStay` scans only `input.guestTexts.slice(0,
GUEST_HISTORY)`. Reasons:

- It matches the #183 spec and its issue item 1 (an amenity reply in a long thread is sent).
- It makes the guard use one history window everywhere: `guestStays` already reads only the last
  `GUEST_HISTORY` messages, so a stay older than 10 messages can neither be re-checked nor gate a
  hold, instead of gating a hold it can never tie to a stay.
- It stays fail closed where it matters: any `check_availability` or `get_quote` call in the run
  (`calendarCalled`) still makes the conversation about a stay, and a claim that names its own dates
  is handled by the re-check before the gate is reached.

Then pin the choice with unit tests: an 11-element `guestTexts` whose only stay message is the
oldest sends the umbrella reply; the same stay message at index 9 (the 10th, inside the window)
escalates it.

## Relevant Files

Use these files to resolve the chore:

- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts` - holds `aboutStay`
  (scans every guest message today, with the "Every guest message counts" comment), `GUEST_HISTORY
= 10`, `guestStays` (already sliced) and the module header comment describing the decision.
- `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts` - the guard's
  unit tests; the `decide` helper and the "sends replies that are not about a stay (issue #183)"
  block where the new cases go.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` - the feature doc;
  its "Availability guard" section, decision step (5), says `aboutStay` scans every guest message
  (sentence to remove and step (5) wording to scope), and its test list (lines around the "Issue
  #183" entry) gets an "Issue #188" entry.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - builds `guestTexts` (newest
  first) from the thread and calls `decideAvailabilityGuard`; read only, to confirm the order the
  slice relies on. No change.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` - `THREAD_LIMIT = 20`, the source of
  the up-to-20 messages; read only. No change.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts` - run tests of the
  guard inside a turn; read only, to confirm no case relies on a stay older than 10 guest messages.
- `apps/guest-communication-agent/AGENTS.md` - workspace conventions (comments state the fact, no
  changelog-shaped comments).
- `specs/issue-183-adw-a3697cd4-sdlc_planner-scope-availability-guard-to-stays.md` - the spec this
  chore aligns the code with.
- `docs/conditional-docs.md` - indexes `tenant-agent-availability-quote.md` ("When changing the
  availability guard"); no new doc, so no index change.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Scope `aboutStay` to the last `GUEST_HISTORY` guest messages

- In `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`, delete the two-line
  comment above `aboutStay` ("Every guest message counts, not only the last GUEST_HISTORY: a stay
  named earlier still makes a later claim a stay claim.").
- Change `input.guestTexts.some((text) => ...)` to
  `input.guestTexts.slice(0, GUEST_HISTORY).some((text) => ...)`. Body otherwise unchanged
  (`namesDates`, `STAY_WORD_PATTERN`, `CLAIM_PATTERN` on the normalized text; `calendarCalled`
  short-circuit first).
- In the module header comment, make the gate's window explicit: replace "With nothing checked, a
  stay claim is held only when the conversation is about a stay." with "With nothing checked, a stay
  claim is held only when the conversation is about a stay: a calendar tool ran, or one of the last
  10 guest messages names a date, a stay word or an availability word." Keep the rest of the
  header. No em-dash anywhere.

### 2. Pin the window with unit tests

- In `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts`, add a
  `describe("reads only the last 10 guest messages for the stay gate (issue #188)", ...)` inside
  `describe("decideAvailabilityGuard")`, after the "sends replies that are not about a stay (issue
  #183)" block, with:
  - a shared list of 10 non-stay guest messages, newest first, none containing a date, a stay word
    (weekend, night, stay, book, booking, come, arrive, check-in, ...) or an availability word
    (available, free, booked, taken, ...), e.g. "Do you have beach umbrellas?", "Thanks!", "Is there
    a supermarket nearby?", "Where is the nearest beach?", "Can we bring a dog?", "Is there a
    hairdryer?", "How far is the airport?", "Any restaurant tips?", "Is the area quiet?", "Hello".
  - it "sends an amenity reply when the only stay message is older than the last 10":
    `decide("Two beach umbrellas are available in the hall cupboard.", { guestTexts: [...recent,
"Can we book 18 to 21 February 2027?"] })` (11 elements, stay message last = oldest) equals
    `{ action: "send" }`. Assert `guestTexts.length === 11` in the test so the fixture cannot drift.
  - it "holds the same reply when the stay message is the 10th newest":
    `guestTexts: [...recent.slice(0, 9), "Can we book 18 to 21 February 2027?", recent[9]]` (stay
    message at index 9) equals `{ action: "escalate" }`.
  - Check by reasoning before running: with `checked: []` and no stay in the reply, `guestStays`
    finds nothing in the first 10 in case one (so no `check`), and the claim then reaches the gate;
    in case two `guestStays` finds the stay at index 9 and returns `check`. If so, make case two use
    a stay word without a parsable stay (e.g. "Can we book next weekend?") so the claim reaches the
    gate and escalates; the point is the gate, not the re-check. Pick the fixture that gives
    `{ action: "escalate" }` and keep both cases on the gate path.
- Confirm by running the unit tests that case one fails on the unchanged code (escalate) and passes
  after step 1.

### 3. Update the feature doc

- In `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`, "Availability
  guard" decision step (5): change "or any guest message names a date, a stay word ... or an
  availability word" to "or one of the last 10 guest messages (`GUEST_HISTORY`, the same window as
  step (2)) names a date, a stay word ... or an availability word", and remove the sentence
  "`aboutStay` scans every guest message, not only the last `GUEST_HISTORY`: a stay named earlier
  still makes a later claim a stay claim."
- In the same doc's test list, after the "Issue #183" entry, add: "- Issue #188:
  `availability-guard.unit.test.ts` \"reads only the last 10 guest messages for the stay gate
  (issue #188)\" (an amenity reply is sent when the only stay message is the 11th newest, and held
  when it is the 10th)."
- `docs/conditional-docs.md` already points at this doc for availability guard changes; no edit.

### 4. Run the validation commands

- Run every command in `Validation Commands` below; all must pass.

## Test Coverage

- `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts` (Vitest
  `*.unit.test.ts`, pure logic), new block "reads only the last 10 guest messages for the stay gate
  (issue #188)": the 11-message case fails without this change (the current code escalates on the
  oldest "book" message) and catches any future widening of the gate; the 10th-message case catches
  the window shrinking or the slice being dropped the other way. Nothing tests the window today.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the guard and test still typecheck.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules on the changed files.
- `yarn prettier --check .` - formatting of the code, test, doc and this spec.
- `yarn knip` - no unused export or file introduced.
- `yarn check:em-dash` - no em-dash in any tracked file (lefthook pre-commit check).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - the new cases pass and the
  existing guard and `guest-reply` run tests do not regress.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the workspace still builds.

## Notes

- No database change: `supabase/` is untouched, so the pgTAP steps do not apply.
- No UI or user-visible web flow changes; `guest-communication-agent` is never started by ADW and
  there is no E2E suite, so no E2E spec or screenshots.
- The agent's eval suite (`yarn workspace guest-communication-agent eval`) is not run (real model,
  costs money); this change only narrows when a nothing-checked claim is held.
- Commit scope: `guest-communication-agent` for the code, test and app doc; no scope for this spec.
