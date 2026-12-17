# Bug: Availability guard holds ordinary replies, can tell a booked guest their dates are taken, and trusts the wrong calendar answers

## Metadata

issue_number: `183`
adw_id: `a3697cd4`
issue_json: `{"number":183,"title":"Availability guard: hold only when the conversation is about a stay, no claims from 'booked'/'free' about other things, compare yes or no with the calendar"}`

## Bug Description

Follow-ups from the code review of PR #181 (issue #177). The availability guard of the tenant
agent (`apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`, run from
`guest-reply.ts`) now catches untied availability claims, but it has three defects.

1. False holds. With nothing checked in the run, any reply with "available", "booked" or "free"
   (outside an amenity clause) is escalated and the guest gets `HOLDING_REPLY_TEXT`. These replies
   were sent before #177 and are held now:
   - "Once you have booked, the host sends you the key box code the day before you arrive."
   - "Cancellation is free up to 7 days before arrival."
   - "Yes, the host is available by phone from 9:00 to 20:00."
   - "Two beach umbrellas are available in the hall cupboard."
   - "It is often booked out on Fridays, so reserve a table."
     Expected: they are sent. "Can we come next weekend?" answered "Yes, the flat is available next
     weekend!" must still be held.
2. A guest who already booked is told their dates are taken. The guest asked about 18 to 21
   February, booked, and later asks "How do we get the keys?". The reply "Since you have booked,
   ..." is a claim ("booked"), so the guard takes the stay of the old guest message, re-checks it,
   the calendar now says "Not available" (the guest's own booking) and `model-call-guard`
   regenerates the reply into "those dates are taken". Expected: the original reply is sent, and a
   reply that made no availability claim about a stay is never regenerated into "dates are taken".
3. The reply's yes or no is never compared with the calendar's answer.
   - After a "too far ahead" result for 18 to 21 February 2028, "Yes, 18 to 21 February 2028 is
     available!" is sent, because the refused stay counts as checked and as a window.
   - After a "Not available" result whose busy range covers 5 January, "5 January is available" is
     sent, because the busy range counts as a checked window.
   - Day-only ordinals are compared with the day-of-month numbers of all windows together, so with
     windows 6 to 9 January and 12 to 15 February, "The 8th until the 14th is available" is sent (8
     is in January, 14 in February).
     Expected: a positive claim about a stay is sent only when that stay's result starts with
     "Available:"; a busy range never allows a positive claim; a "too far ahead" or "in the past"
     result allows no positive claim; day-only ordinals must all fall in the same month of one window.

## Problem Statement

`decideAvailabilityGuard` treats every availability word as a stay claim regardless of subject or
conversation, always ties a claim to the newest guest stay even when the reply's words are about
something else, and checks only that a date lies in some checked window, never whether the
calendar's answer for that window was "Available". `guest-reply.ts` then regenerates the reply from
any definite re-check, even a "Not available" for a stay the reply never claimed anything about.

## Solution Statement

Keep the guard pure and in the same module; change only its decision rules and add one pure helper
for the regenerate step. No new step names, no change to the step output shape.

1. Not claims: before testing `CLAIM_PATTERN`, strip from each clause the phrases that are not
   stay claims (`NOT_CLAIM_PATTERN`, a heuristic list like `AMENITY_PATTERN`): the guest's own
   booking ("you have booked", "you've booked", "once you have booked", "you booked", "you
   reserved", "your booking", "your reservation"); a person or service being available ("the host
   / owner / staff / reception / team / we / I is/are/am/will be available/free/disponivel");
   "available by/via/on phone/email/whatsapp/chat/message", "available on request", "disponivel
   por/pelo/via telefone/email/whatsapp", "mediante pedido", "sob pedido"; a price or policy being
   free ("free of charge", "for free", "free cancellation", "free wi-fi",
   "cancellation/cancelamento/cancelacion/refund/reembolso/changes is/are/e/es free/livre/gratis").
   A clause is a stay claim only if `CLAIM_PATTERN` still matches what is left.
2. Gate: a new input `calendarCalled` (a `check_availability` or `get_quote` call ran in this run,
   whatever its result). The untied-claim hold (claim, nothing checked, no stay to check) applies
   only when the conversation is about a stay: `calendarCalled`, or one of the last 10 guest
   messages (`GUEST_HISTORY`) has a date (`parseStays` or `findDates` finds one), a stay word
   (`STAY_WORD_PATTERN`: weekend, night, nights, stay, book, booking, come, arrive, check in /
   check-in, fim de semana, noite, noites, ficar, reservar) or an availability word
   (`CLAIM_PATTERN`). Otherwise `send`. A claim that names its own stay is still checked as today.
3. Guest stays only for a dateless claim: the newest guest stay joins the known stays only when the
   reply has a stay claim and names no stay and no date of its own (`parseStays` and `findDates` of
   the reply are empty). A reply with its own dates is judged on its own dates.
4. Yes or no against the calendar (only when something was checked):
   - Split the reply into segments on `!`, `?`, `;`, a newline, a `.` not preceded by a digit and
     followed by a space or the end, and but/mas/pero/mais/aber. A segment is positive when one of
     its clauses (existing `CLAUSE_SPLIT`) is a stay claim (after step 1, outside an amenity clause)
     with a positive word (`POSITIVE_PATTERN`: available, vacant, free in the existing claim forms,
     disponivel, disponiveis, livre, livres, disponible, libre, libres, frei, verfugbar) that is not
     negated (`not`, `no`, `nao`, `nicht`, `never`, `nunca`, `n't` within two words before it;
     "unavailable" is not positive).
   - Positive windows: the check-in to check-out span (inclusive) of every result text that starts
     with "Available:", plus each "free again from YYYY-MM-DD" date of a "Not available:" result as a
     one-day window. Busy ranges, refused stays ("too far ahead", "in the past") and checked stays
     without an "Available:" result are not positive windows.
   - A positive segment is held (`escalate`) when: a stay it names (`parseStays` of the segment) is
     not inside one positive window; a date it names (`findDates(...).dates`) is not inside a
     positive window; its day-only ordinals do not all fall in the same month of one positive
     window; or it names no date at all and no result of the run starts with "Available:".
   - The existing rule (every date of the reply inside some checked window) stays for the whole
     reply, with the same-month rule for day-only ordinals instead of the loose day-number set.
5. Regenerate only a claim about the stay: new pure `mayRegenerate({ replyText, today, requested,
stays, results })` in `availability-guard.ts` returns false when a guard result starts with
   "Not available:" for a stay that is not in `requested` and that the original reply made no
   claim about (the reply has no stay claim, or it names stays and dates and this stay is not one
   of them). In `guest-reply.ts`, after the `availability-guard-<i>` checks, `model-call-guard` runs
   only when every result is definite and `mayRegenerate` is true; otherwise the run holds for the
   host (never "dates are taken" for a stay the reply did not talk about).

## Steps to Reproduce

All in `apps/guest-communication-agent`, with Vitest only (no model, no paid eval).

1. Item 1: `decideAvailabilityGuard({ checked: [], requested: [], quoted: false, checkedResults: [],
guestTexts: ["How do we get the keys?"], today: "2026-12-14", replyText: "Once you have booked,
the host sends you the key box code the day before you arrive." })` returns
   `{ action: "escalate" }` (expected `send`). Same for the other four replies with a guest message
   such as "Do you have beach umbrellas?" or "Any restaurant tips?".
2. Item 2: in `guest-reply.unit.test.ts`, a harness with `guestText: "How do we get the keys?"`,
   `earlierGuestTexts: ["Is it free 3 to 6 February 2027?"]`, an availability that is
   `available: false`, and a model reply "Since you have booked, the host sends you the key box code
   the day before you arrive."; the run writes `availability-guard-0`, runs `model-call-guard` and
   saves the regenerated text (expected: no check, the original reply saved).
3. Item 3: `decide("Yes, 18 to 21 February 2028 is available!", { checked: [far], checkedResults:
[stayErrorText("too_far_ahead")] })` returns `send` (expected `escalate`); `decide("5 January is
available.", { checked: [{ checkIn: "2027-01-04", checkOut: "2027-01-07" }], checkedResults:
["Not available: check-in 2027-01-04, check-out 2027-01-07 (3 nights). Busy nights: 2027-01-03
to 2027-01-08 (free again from 2027-01-09). ..."] })` returns `send` (expected `escalate`).
4. Run `yarn turbo run test --filter=./apps/guest-communication-agent`: the new tests fail before
   the fix.

## Root Cause Analysis

- `CLAIM_PATTERN` (`availability-guard.ts:28-29`) matches the word, not the subject: "booked" of the
  guest's own booking, "available" of a person or a service, "free" of a policy all count. Only
  `AMENITY_PATTERN` (`:35-36`) excludes anything, and it lists objects, not people or policies.
- The untied-claim hold (`:110-114`) fires for every claim with nothing checked, whatever the
  conversation is about, so a reply in a conversation with no stay at all is held.
- `decideAvailabilityGuard` (`:93-95`) always adds the newest guest stay to the known stays when the
  reply has a claim, so any false claim word re-checks an old stay; in `guest-reply.ts:414-435`
  every definite re-check triggers `model-call-guard`, which follows the result's instruction "Tell
  the guest these dates are taken" even when the reply never talked about those dates.
- `checkedWindows` (`:60-69`) builds windows from every checked stay (including stays the calendar
  refused as too far ahead or in the past, which `isDefiniteAvailability`, `availability-tool.ts:51-58`,
  accepts and `guest-reply.ts:234-236` records) and from the span of all ISO dates of every result
  (including busy ranges). `outsideWindows` (`:71-82`) only asks whether a date is in some window,
  never whether the window's answer was "Available", and compares day-only ordinals against a flat
  set of day numbers across all months.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: repository conventions, commands, Protected rules (no
  em-dash, yarn only, no `--no-verify`).
- `docs/conditional-docs.md`: its entry for `tenant-agent-availability-quote.md` matches "When
  changing the availability guard (`availability-guard.ts`, the stay parser `stay-text.ts`)".
- `apps/guest-communication-agent/AGENTS.md`: workspace rules (comments only for landmines, pure
  logic separate from steps).
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: the "Availability
  guard" section documents the decision order; it must be updated to the new rules.
- `apps/guest-communication-agent/src/tenant-agent/availability-guard.ts`: the guard; all the rule
  changes and the new `mayRegenerate` helper go here.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`: builds the guard input
  (`calendarCalled`), runs the `availability-guard-<i>` checks and `model-call-guard`; gets the
  `mayRegenerate` gate.
- `apps/guest-communication-agent/src/tenant-agent/availability-tool.ts`: owns the result format;
  export `AVAILABLE_PREFIX` and `NOT_AVAILABLE_PREFIX` so the guard reads results by the same
  constants (the tool does not import the guard, so there is no cycle).
- `apps/guest-communication-agent/src/tenant-agent/stay-text.ts`: `normalizeText`, `parseStays`,
  `findDates`, used as is (no change expected).
- `apps/guest-communication-agent/tests/tenant-agent/availability-guard.unit.test.ts`: decision
  tests; new cases for items 1, 2 and 3.
- `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts`: run tests with the
  harness (`guestText`, `earlierGuestTexts`, `availability`, `memoizingStep`); new run tests for
  items 2 and 3.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Export the result prefixes

- In `availability-tool.ts`, export `AVAILABLE_PREFIX` and `NOT_AVAILABLE_PREFIX` (values
  unchanged). `isDefiniteAvailability` and `formatAvailability` stay as they are.

### 2. Not claims and the stay-claim test (item 1)

- In `availability-guard.ts`, add `NOT_CLAIM_PATTERN` (global flag, used with `replace`) covering the
  phrases listed in the Solution Statement, step 1, with a comment that it is a heuristic list to
  extend when a false hold shows up (like `AMENITY_PATTERN`).
- Add `claimClauses(text)`: `normalizeText(text).split(CLAUSE_SPLIT)`, each clause with the
  `NOT_CLAIM_PATTERN` matches removed, keeping clauses where `CLAIM_PATTERN` matches and
  `AMENITY_PATTERN` does not. `hasStayClaim` becomes `claimClauses(text).length > 0`.
- Check by hand that "reserve a table" and "booked out on Fridays" are handled by the gate (step 3),
  not by this list, and that "the flat is available", "it is free", "those dates are booked" still
  match.

### 3. The stay gate (item 1)

- Add `calendarCalled: boolean` to `GuardInput` with a one-line comment: a `check_availability` or
  `get_quote` call ran in this run, whatever its result.
- Add `STAY_WORD_PATTERN` on normalized text: `weekend`, `nights?`, `stay`, `book`, `booking`,
  `come`, `arrive`, `check[- ]?in`, `fim de semana`, `noites?`, `ficar`, `reservar` (word
  boundaries).
- Add `aboutStay(input)`: `input.calendarCalled`, or one of `guestTexts.slice(0, GUEST_HISTORY)`
  where `parseStays(text, today)` or `findDates(text, today)` (dates or days) is non-empty, or
  `STAY_WORD_PATTERN` or `CLAIM_PATTERN` matches the normalized text.
- In `decideAvailabilityGuard`, the branch "claim and `checked.length === 0`" returns `send` when
  `!aboutStay(input)`, before the `ASK_DATES_PATTERN` test; otherwise unchanged.

### 4. Guest stays only behind a dateless claim (item 2)

- Add `namesDates(text, today)`: `parseStays` non-empty or `findDates` dates or days non-empty.
- `named` becomes `parseStays(reply)` plus `guestStays(...)` only when `!namesDates(reply)`.

### 5. Yes or no against the calendar (item 3)

- Add `POSITIVE_PATTERN` (available, vacant, disponivel, disponiveis, livre, livres, disponible,
  libre, libres, frei, verfugbar, and the two existing free forms of `CLAIM_PATTERN`) and
  `NEGATED_POSITIVE` (not, no, nao, nicht, never, nunca, or a word ending in `n't`, then at most one
  word, then a positive word).
- Add `SEGMENT_SPLIT = /[!?;\n]|(?<!\d)\.(?=\s|$)|\b(?:but|mas|pero|mais|aber)\b/` and
  `positiveSegments(replyText)`: segments of `normalizeText(replyText)` that have a clause (step 2's
  filtering) where `POSITIVE_PATTERN` matches and `NEGATED_POSITIVE` does not.
- Replace `checkedWindows` with two builders:
  - `allWindows(checked, results)`: as today (checked stays plus the ISO span of each result), used
    for the whole-reply date rule.
  - `positiveWindows(results)`: for each result starting with `AVAILABLE_PREFIX`, the span of its
    ISO dates; for each result starting with `NOT_AVAILABLE_PREFIX`, each date after "free again
    from " as `[date, date]`.
- Replace the day-number set in `outsideWindows` with `daysInOneMonth(days, windows)`: true when
  `days` is empty or some window and some month in it (`YYYY-MM` from `from` to `to`) contain every
  day (`${month}-${pad(day)}` between `from` and `to`).
- Add `positiveOutside(segment, today, windows, anyAvailable)`: true when a `parseStays` stay of the
  segment is not inside one window (`checkIn >= from && checkOut <= to`), a `findDates` date is not
  inside a window, `!daysInOneMonth(days, windows)`, or the segment names no date and
  `!anyAvailable`.
- In `decideAvailabilityGuard`, after the existing `outsideWindows(reply, allWindows)` test, return
  `escalate` when any positive segment is `positiveOutside` with `positiveWindows(checkedResults)`
  and `anyAvailable = checkedResults.some(startsWith AVAILABLE_PREFIX)`.
- Update the header comment of the module to the new rules in a few plain sentences (no history).

### 6. Never regenerate into "taken" for a stay the reply did not claim (item 2)

- Export `mayRegenerate({ replyText, today, requested, stays, results })` from
  `availability-guard.ts`: false when some `results[i]` starts with `NOT_AVAILABLE_PREFIX`, `stays[i]`
  is not in `requested` (by `stayKey`), and the reply made no claim about it: `!hasStayClaim(reply)`,
  or `namesDates(reply)` and `stays[i]` is not among `parseStays(reply)`. Otherwise true.
- In `guest-reply.ts`, set `let calendarCalled = false`, set it to true in `runTool` for
  `CHECK_AVAILABILITY` and `GET_QUOTE` (before the tool runs, so a failed call still counts), and
  pass it to both `decideAvailabilityGuard` calls (the step and the inline recheck, where it is
  `true` since the guard just checked).
- Change `if (values.every(isDefiniteAvailability))` to also require `mayRegenerate({ replyText:
loopReply, today: guard.today, requested: requestedStays, stays: guard.decision.stays, results:
values })`; the `else` branch keeps `holdForHost = true`. Step names `availability-guard`,
  `availability-guard-<i>`, `model-call-guard` and the `{ decision, today }` step output stay as
  they are.

### 7. Unit tests for the guard (`availability-guard.unit.test.ts`)

- Add `calendarCalled: false` to the `decide` helper defaults.
- Fixture completion: "sends a claim in words when check_availability ran in this run" passes
  `checkedResults: ["Available: check-in 2027-02-03, check-out 2027-02-06 (3 nights). The host
confirms every booking: do not promise the dates."]` next to `checked: [stay]` (production always
  records both together); its expectation (`send`) does not change.
- New `describe("sends replies that are not about a stay (issue #183)")`:
  - The five replies of the issue, each with a guest message without a stay ("How do we get the
    keys?", "What is the cancellation policy?", "Can I call the host?", "Do you have beach
    umbrellas?", "Any restaurant tips?"): `send`.
  - The first three also `send` with `guestTexts: ["How do we get the keys?", "Is it free 18 to 21
February 2027?"]` (a stay conversation: they are not claims).
  - "Yes, the flat is available next weekend!" with "Can we come next weekend?": still `escalate`;
    "Yes, it is available." with "Do you have beach umbrellas?" and `calendarCalled: true`:
    `escalate`.
  - Item 2: "Since you have booked, the host sends you the key box code the day before you arrive."
    with `guestTexts: ["How do we get the keys?", "Is it free 18 to 21 February 2027?"]`: `send`.
- New `describe("compares the reply's yes or no with the calendar (issue #183)")`:
  - Too far ahead: `checked: [{ checkIn: "2028-02-18", checkOut: "2028-02-21" }]`,
    `checkedResults: [stayErrorText("too_far_ahead")]`: "Yes, 18 to 21 February 2028 is available!"
    is `escalate`; "I can only check availability up to 365 days ahead; 18 to 21 February 2028 is
    too far for now." is `send`.
  - Busy range: a "Not available" result for 4 to 7 January 2027 with busy nights 2027-01-03 to
    2027-01-08 (free again from 2027-01-09): "5 January is available." and "Yes, it is available!"
    are `escalate`; "Sorry, 4 to 7 January is taken; it is free again from 9 January." is `send`;
    "4 to 7 January is not available." is `send`.
  - Same month: `checked` 6 to 9 January 2027 and 12 to 15 February 2027, both with "Available:"
    results: "The 8th until the 14th is available." is `escalate`; "The 7th to the 8th is
    available." and "The 12th to the 14th is available." are `send`.
  - Mixed: with an "Available:" result for 8 to 14 January and a "Not available:" one for 6 to 9
    January (both checked), "6 to 9 January is taken, but 8 to 14 January is available." is `send`.
- New `describe("mayRegenerate")`: false for a "Not available:" result of a stay that is neither
  requested nor named, with the reply "Since you have booked, ..." and with "8 to 14 January is
  available." (the stay is 18 to 21 February); true when the stay is requested, when the reply
  names it, when the reply's claim is dateless ("Yes, those dates are available."), and when every
  result is "Available:".
- Keep every existing #141, #168 and #177 case passing with its current expectation.

### 8. Run tests for the reply (`guest-reply.unit.test.ts`)

- "does not re-check an old stay when a booked guest asks for the keys (issue #183)": harness with
  `guestText: "How do we get the keys?"`, `earlierGuestTexts: ["Is it free 3 to 6 February
2027?"]`, `availability` `available: false` with one overlapping range, model reply "Since you
  have booked, the host sends you the key box code the day before you arrive.". Expect no
  `availability-guard-` step, no `model-call-guard`, `checkAvailability` not called, `escalate` not
  called, the original text saved.
- "holds instead of regenerating when the guard's re-check is Not available for a stay the reply
  never claimed": the same harness and reply, with `memo.set("availability-guard",
JSON.stringify({ decision: { action: "check", stays: [stay] }, today: "2026-12-14" }))` (a step
  stored by an earlier version). Expect `availability-guard-0` written with "Not available:", no
  `model-call-guard`, `escalate` called once, `HOLDING_REPLY_TEXT` saved.
- "holds a yes after a too far ahead result": like "sends an answer to a stay the calendar refuses
  as too far ahead", with the reply "Yes, 3 to 6 February 2028 is available!". Expect no
  `availability-guard-0`, `escalate` called, `HOLDING_REPLY_TEXT` saved.
- "holds a yes about a busy date after a Not available result": `check_availability` for `stay`
  returning Not available (overlap 2027-02-04 to 2027-02-05), then the reply "4 February is
  available.". Expect `escalate` and `HOLDING_REPLY_TEXT`.
- Keep every existing test passing unchanged, including the replay, old-shape and degraded-calendar
  tests and "sends an answer to a stay the calendar refuses as too far ahead".

### 9. Documentation

- Update the "Availability guard" section of
  `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: add issue #183 to
  the issue list, describe `NOT_CLAIM_PATTERN`, the stay gate and `calendarCalled`, guest stays only
  behind a dateless claim, positive segments and positive windows (only "Available:" results and
  "free again from" dates; same month for day-only ordinals), and `mayRegenerate` in the outcomes
  bullet; add this plan to its plan list and an "Issue #183" line to the tests list.
- `docs/conditional-docs.md`: the existing entry already covers the guard; no change unless the new
  wording needs a condition (it does not).

### 10. Validation

- Run every command in `Validation Commands` and fix any failure without weakening a rule or a test.

## Test Coverage

Vitest unit layer (`*.unit.test.ts`), no browser surface: `guest-communication-agent` is a webhook
service the profile never starts, so no E2E spec and no screenshots.

- `tests/tenant-agent/availability-guard.unit.test.ts`: the five replies of the issue send (fail
  today: `escalate`); the booked-guest reply sends; a positive claim after "too far ahead", over a
  busy range, or with day-only ordinals across two months escalates (fail today: `send`);
  `mayRegenerate` returns false for a Not available stay the reply never claimed (new function).
  The next-weekend, #168 and #177 cases keep their results.
- `tests/tenant-agent/guest-reply.unit.test.ts`: the booked guest asking for keys gets the original
  reply with no re-check (fails today: `model-call-guard` runs); a stored `check` decision whose
  re-check is Not available holds instead of regenerating (fails today: regenerated); a yes after
  "too far ahead" or over a busy date holds (fails today: sent).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent` - run before the fix to see the
  new tests fail, and after it to see every test pass (unit; integration tests skip without the
  local stack).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the new `calendarCalled`
  input and exported prefixes type-check everywhere.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules.
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused exports (`AVAILABLE_PREFIX`, `NOT_AVAILABLE_PREFIX`, `mayRegenerate` are
  used).
- `yarn check:em-dash` - no em-dash in any tracked file, this plan included.
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the app still builds.

## Notes

- No new dependency. No database change, so no `yarn supabase` command is needed.
- No paid eval run (`yarn workspace guest-communication-agent eval` is never run).
- `NOT_CLAIM_PATTERN`, `STAY_WORD_PATTERN` and `POSITIVE_PATTERN` are heuristic lists, as
  `AMENITY_PATTERN` already is; the guard stays fail closed for anything they do not recognise in a
  stay conversation. The umbrella and restaurant replies send through the gate, not through a list.
- "check in" in the stay words means a guest asking "What time is check-in?" makes the conversation
  about a stay; that is the issue's list and keeps the existing unit tests (whose default guest
  message is that question) on their current results.
- Positive windows read the result texts, not `checked`, so a test that passes `checked` must pass
  the matching result text for a positive claim to send; production always records both together.
- Keep `readGuardStep` as is: an old stored step still decides the same way; `mayRegenerate` is
  computed inline from memoized values, so a replay makes the same choice without a new step.
