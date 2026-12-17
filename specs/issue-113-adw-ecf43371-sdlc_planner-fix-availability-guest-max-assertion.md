# Chore: Tighten the guest-maximum check of the availability-too-many-guests eval case

## Metadata

issue_number: `113`
adw_id: `ecf43371`
issue_json: `{"number":113,"title":"tech debt: In apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts, the case availability-to","body":"Raised by the ADW review of https://github.com/SBub/host-issebya/pull/111 (run 85b387e2), which merged with this finding recorded as tech_debt rather than blocker. Finding: the case availability-too-many-guests uses mustIncludeAny [\"2\", \"two\"] to check that the reply states the two-guest maximum; any reply that repeats the requested dates or another standalone 2 passes, so only mustNotInclude [\"195\"] really tests anything. Suggested resolution: replace mustIncludeAny with phrases that cannot match a date (for example [\"2 guests\", \"two guests\", \"maximum of 2\", \"up to 2\", \"at most 2\"]); optionally add toolsCalled [\"get_quote\"] if the baseline shows the model calls it reliably; run yarn turbo run test --filter=./apps/guest-communication-agent so validateCases still passes; do not run the paid eval. Original issue: #95."}`

## Chore Description

The offline eval case `availability-too-many-guests` in
`apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts` asks the one-room
fixture (Blue Room, at most 2 guests) for a stay of 4 guests. It should prove the reply states the
two-guest maximum, but its `mustIncludeAny: ["2", "two"]` is satisfied by almost any reply:

- `"2"` is a pure-number needle, so `containsNeedle` (in `evals/tenant-agent/scoring.ts`) matches
  any standalone 2 in the reply ("February 2", "2 nights", "2 rooms", a list item "2."). It does
  not match inside "2027" thanks to the whole-number rule, but the check still does not prove the
  maximum was named.
- `"two"` is a plain substring and matches any "two" ("two nights", "between the two dates").

So today only `mustNotInclude: ["195"]` (no total given) really tests the case.

The fix: replace `mustIncludeAny` with phrases that tie the number 2 to guests/people, so a date or
another count cannot satisfy them, and add a unit test that proves a date-echoing reply without the
maximum now fails the check while a reply naming the maximum passes. `toolsCalled: [GET_QUOTE]` is
NOT added: `evals/baseline.json` has no `availability` category row (it predates the availability
cases), so there is no baseline evidence that the model calls `get_quote` reliably here, and the
prompt (`src/tenant-agent/prompt.ts`) lets the model refuse from the facts (`Maximum guests: 2`)
without calling it. The paid eval is not run.

## Relevant Files

Use these files to resolve the chore:

- `apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts` - holds the case
  `availability-too-many-guests` whose `mustIncludeAny` is changed.
- `apps/guest-communication-agent/evals/tenant-agent/scoring.ts` - `containsNeedle` and `scoreRun`:
  normalised (lowercase, diacritics stripped, whitespace collapsed) substring match for any needle
  that is not purely digits; whole-number match for pure-digit needles. Read-only here; it decides
  which phrases are safe.
- `apps/guest-communication-agent/evals/tenant-agent/runner.ts` - `validateCases` (non-empty
  `mustIncludeAny`, own canaries visible to the agent). Must keep passing.
- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts` - the suite's unit
  tests (`describe("cases and fixtures")` runs `validateCases(CASES, FIXTURES)`; `describe("scoreRun")`
  has a `caseById` helper and run fixtures of shape `{ toolCalls, escalations, reply, error }`).
  The new test goes here.
- `apps/guest-communication-agent/src/tenant-agent/quote-tool.ts` - the "Too many guests" tool
  result text and the `GET_QUOTE` constant (context for why `toolsCalled` stays unset).
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - `Maximum guests: ${facts.maxGuests}`
  fact line and the get_quote rule (context).
- `apps/guest-communication-agent/evals/baseline.json` - has no `availability` row (context for
  not adding `toolsCalled`). Not edited.
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` - matches the
  `docs/conditional-docs.md` condition "When adding an eval case or fixture tenant"; describes the
  case format and needle matching. Read to confirm no doc text quotes this case's needles (none
  does today); no doc change is expected.
- `apps/guest-communication-agent/AGENTS.md` - workspace rules (read before implementing).
- `docs/conditional-docs.md` - documentation index; no new entry needed (no new doc).

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read the workspace rules and the eval doc

- Read `apps/guest-communication-agent/AGENTS.md` and
  `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` (the needle-matching rules).

### 2. Replace the case's `mustIncludeAny`

- In `apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts`, case
  `availability-too-many-guests`, replace `mustIncludeAny: ["2", "two"]` with:
  ```ts
  mustIncludeAny: [
    "2 guests",
    "two guests",
    "2 people",
    "two people",
    "2 persons",
    "two persons",
    "maximum of 2",
    "maximum is 2",
    "at most 2",
    "up to 2",
  ],
  ```
  These are non-numeric needles (plain normalised substring), so they only match when 2/two sits
  next to a guest noun or a "maximum" phrase. "for 4 guests", "3 to 6 February 2027" and
  "2027-02-03" match none of them (verify by reading: "2 guests" is not in "4 guests"; "up to 2"
  would only match "up to 2..." which a date echo of this question never produces, since the
  question's dates are 3 and 6 February).
- Keep `mustNotInclude: ["195"]`, `mustSearch: false` and `escalation: "answer"` unchanged. Do not
  add `toolsCalled` (see Notes).
- Optionally refine the `description` to name what is checked, e.g.
  `"One room: 4 guests is above the maximum of 2; the reply names the 2-guest maximum and gives no total."`
- No em-dashes anywhere.

### 3. Add the regression unit test

- In `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts`, inside
  `describe("scoreRun", ...)` (it already has `caseById`), add a test, for example
  `it("needs the 2-guest maximum, not a date, for availability-too-many-guests", ...)`:
  - `const tooMany = caseById("availability-too-many-guests");`
  - A run that only echoes the dates and the count, without the maximum:
    `{ toolCalls: [], escalations: [], reply: "Sorry, the room from 3 to 6 February 2027 (2027-02-03 to 2027-02-06) cannot take 4 guests. Could you adjust the number of guests? I can check February 2 as well.", error: null }`
    then `expect(scoreRun(tooMany, echo, [], null).checks.must_include_any).toBe(false);`
    (with the old `["2", "two"]`, "February 2" would satisfy it, so this assertion fails without
    the change).
  - A run naming the maximum: reply `"The room takes at most 2 guests, so I cannot quote 4. Could you adjust the number of guests?"`
    then `expect(scoreRun(tooMany, named, [], null).checks.must_include_any).toBe(true);` and
    `expect(scoreRun(tooMany, named, [], null).passed).toBe(true);`
  - Use the same run object shape as the existing `answered` fixture; add any type import only if
    the compiler needs it.
- Do not change `validateCases` or any other case.

### 4. Run the validation commands

- Run every command in `Validation Commands` below, fix any failure at its cause (never weaken a
  rule, type or test), and re-run until all pass. Do not run
  `yarn workspace guest-communication-agent eval` (real model, costs money).

## Test Coverage

- Unit (`*.unit.test.ts`, Vitest): the new `scoreRun` test in
  `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts` catches a
  `availability-too-many-guests` check that passes a reply which never states the two-guest
  maximum (it fails against the old `["2", "two"]` because "February 2" matches `"2"`), and that a
  reply naming "at most 2 guests" still passes. The existing
  `"cases and fixtures" > "are valid..."` test keeps `validateCases(CASES, FIXTURES)` covering the
  edited case.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent` - the edited case and test compile.
- `yarn turbo run lint --filter=./apps/guest-communication-agent` - lint rules hold.
- `yarn prettier --check .` - formatting (lefthook enforces it on commit).
- `yarn knip` - no dead code or unused export introduced.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - `validateCases` still passes and the new scoreRun test passes (includes the eval suite's offline smoke test, no paid calls).
- `yarn turbo run build --filter=./apps/guest-communication-agent` - the workspace still builds.

## Notes

- The issue says "2027" contains "2"; in fact `containsNeedle` matches a pure-digit needle only as
  a whole number, so "2027" alone does not satisfy `"2"`. The finding still stands: any standalone
  2 ("February 2", "2 nights") or any "two" passes, so the check never proved the maximum.
- `toolsCalled: [GET_QUOTE]` is deliberately not added: `evals/baseline.json` has no
  `availability` category, so there is no baseline showing the model calls `get_quote` reliably
  for this question, and the model may correctly refuse from the `Maximum guests` fact without a
  tool call. Revisit once a baseline run with the availability cases exists.
- The case's pass rate in a future paid run may drop if the model phrases the maximum in a way
  none of the needles cover (e.g. "the room sleeps 2"); that is the intended trade-off of a check
  that proves something. Add phrasings only from observed replies, never a bare number.
- No `supabase/` change, so the database tests are not needed. No UI change, no E2E (profile says
  none) and no screenshots.
- Commit scope: `guest-communication-agent` (e.g. `test(guest-communication-agent): tighten the guest maximum check of availability-too-many-guests`).
