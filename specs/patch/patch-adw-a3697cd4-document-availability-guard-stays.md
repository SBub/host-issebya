# Patch: Document the issue #183 availability guard changes

## Metadata

adw_id: `a3697cd4`
review_change_request: `Issue #1: Spec step 9 (Documentation) is not in the diff. apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md is unchanged on this branch; its "Availability guard" section still describes the old decision order. Add #183 to the issue list, NOT_CLAIM_PATTERN, the stay gate and calendarCalled, guest stays only behind a dateless claim, positive segments and positive windows, mayRegenerate in the outcomes bullet, this plan to the plan list and an "Issue #183" line to the tests list. Severity: blocker`

## Issue Summary

**Original Spec:** specs/issue-183-adw-a3697cd4-sdlc_planner-scope-availability-guard-to-stays.md
**Issue:** Spec step 9 was never done. The feature doc
`apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` does not mention
issue #183, `NOT_CLAIM_PATTERN`, the stay gate (`aboutStay`, `calendarCalled`), positive segments
and windows or `mayRegenerate`, so its "Availability guard" section describes the decision order
from before this branch.
**Solution:** Edit only that doc (plan list, "Availability guard" section, Testing list) to match
the code already on this branch (`src/tenant-agent/availability-guard.ts`,
`src/tenant-agent/guest-reply.ts`). No code, test or `docs/conditional-docs.md` change.

## Files to Modify

Use these files to implement the patch:

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the plan to the Specifications list

- After the `specs/issue-177-...` line, add
  `- specs/issue-183-adw-a3697cd4-sdlc_planner-scope-availability-guard-to-stays.md`.

### Step 2: Update the opening paragraph and the claim bullet of "Availability guard"

- Change "Issues #141, #168 and #177." to "Issues #141, #168, #177 and #183.".
- Add `calendarCalled` to the `decideAvailabilityGuard({ ... })` signature and to the inputs list:
  true once `check_availability` or `get_quote` ran in this run's tool loop (set in
  `guest-reply.ts`; the inline re-check after `model-call-guard` passes `true`).
- In the "Availability words" bullet, add: before `CLAIM_PATTERN` is tested, each clause (whitespace
  collapsed) has `NOT_CLAIM_PATTERN` removed: the guest's own booking ("you booked", "your
  booking/reservation"), a person or service being available ("the host is available",
  "available by phone/WhatsApp", "available on request", Portuguese `disponivel por/pelo ...`), and
  a free policy ("free of charge", "for free", "free cancellation/wi-fi/parking", "cancellation is
  free"). A heuristic list to extend when a false hold shows up.

### Step 3: Rewrite the "Decision, in order" bullet to the new order

- (1) no quote and no stay claim: `send`.
- (2) known stays are `requested` plus, with a claim, `parseStays` of the reply and, only when the
  reply names no date (`parseStays` or `findDates` finds nothing), the stays of the newest guest
  message among the last 10 (`GUEST_HISTORY`) that names a stay; de-duplicated.
- (3) any known stay not in `checked`: `check(missing)`. (4) a quote with no claim: `send`.
- (5) a claim with nothing checked: the stay gate `aboutStay` first. The conversation is about a
  stay when `calendarCalled` is true, or any guest message names a date, a stay word
  (`STAY_WORD_PATTERN`: weekend, night(s), stay, book(ing), come, arrive, check-in, fim de semana,
  noite(s), ficar, reservar) or an availability word. Not about a stay: `send` (the umbrella and
  restaurant replies of the issue). About a stay: `escalate` unless the reply only asks for dates
  (`ASK_DATES_PATTERN`). Note that `aboutStay` scans every guest message, not only the last
  `GUEST_HISTORY` (a stay named earlier still makes a later claim a stay claim).
- (6) a claim whose `findDates` date or day-only ordinal lies outside every checked window
  (unchanged definition): `escalate`.
- (7) positive segments: the reply is split into segments (on `! ? ;`, a newline, a sentence `.`
  not inside a number, and but/mas/pero/mais/aber); a segment is positive when one of its claim
  clauses has a positive word (`POSITIVE_PATTERN`: available, vacant, disponivel, livre,
  disponible, libre, frei, verfugbar, "is/are/still free", "free from/on/...") that is not negated
  (`NEGATED_POSITIVE`: "not available", "not yet available"). Positive windows come only from what
  the calendar said is free: the ISO span of an "Available:" result (`AVAILABLE_PREFIX`) and each
  "free again from" day of a "Not available:" result (`NOT_AVAILABLE_PREFIX`); never the
  `too_far_ahead` / `in_the_past` texts. A positive segment escalates when a stay it names is not
  inside one positive window, a date it names is outside them, its day-only ordinals do not all
  fall in one month of one positive window, or it names no date and no result was "Available:".
- (8) otherwise `send`.

### Step 4: Update the outcomes bullet and the Testing list

- In the "Outcomes in `guest-reply.ts`" bullet, after the `availability-guard-<i>` checks: the
  regeneration runs only when every result is definite and `mayRegenerate({ replyText, today,
requested, stays, results })` is true. `mayRegenerate` is false when a re-check is "Not
  available:" for a stay that is not a `get_quote` input and the reply made no claim, or named
  dates other than that stay; then no `model-call-guard` runs and the run holds (escalate,
  `HOLDING_REPLY_TEXT`). It is computed inline from memoized values, so a replay chooses the same
  way without a new step.
- In "## Testing", after the "Issue #177" line, add an "Issue #183" line:
  `availability-guard.unit.test.ts` "sends replies that are not about a stay (issue #183)" (the
  issue's replies in a conversation without a stay, the guest's booking, a person or a free policy
  is not a claim, a stay claim still holds) and "compares the reply's yes or no with the calendar
  (issue #183)" (a booked guest asking for keys is not re-checked, a yes after too far ahead holds,
  no yes over a busy range, day-only ordinals across two months hold, a matching no and yes send),
  plus `mayRegenerate` "refuses a Not available stay the reply never claimed anything about";
  `guest-reply.unit.test.ts` "does not re-check an old stay when a booked guest asks for the
  keys", "holds instead of regenerating when the guard's re-check is Not available for a stay the
  reply never claimed", "holds a yes after a too far ahead result" and "holds a yes about a busy
  date after a Not available result".
- Write no em-dash anywhere (use commas, colons or parentheses). Leave `docs/conditional-docs.md`
  unchanged: its existing entry already covers the guard.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -n "183\|NOT_CLAIM\|calendarCalled\|mayRegenerate\|positive window" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` (each term found)
- `yarn prettier --check .` (if it fails, `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md` and re-check)
- `yarn check:em-dash`
- `yarn knip`
- `yarn turbo run test --filter=./apps/guest-communication-agent` (unchanged code, must still pass)

## Patch Scope

**Lines of code to change:** about 40 lines of Markdown in one doc, no code
**Risk level:** low
**Testing required:** formatting and em-dash checks on the doc; the existing unit tests still pass
