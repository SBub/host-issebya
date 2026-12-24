# Bug: Other-unit secret check attributes codes to the wrong unit, never asks for the opt-in tick, misses letters-only passwords and hides withheld replies in evals

## Metadata

issue_number: `136`
adw_id: `2c65dd22`
issue_json: `{"number":136,"title":"Other-unit secret check: codes attributed to the wrong unit, opt-in tick never asked for, letters-only passwords, withheld count in evals"}`

## Bug Description

Follow-up from the code review of PR #133 (issue #130). The output check in
`apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts` works, but which values it knows,
and to which unit it gives them, leaves the original #109 leak (a guest of one unit receiving
another unit's key box code) open in common layouts.

1. **Wrong unit.** In a property-wide entry each value goes to the unit mentioned last BEFORE it in
   the same line or sentence:
   - `Key box codes: 5813 for 1A, 6047 for 1B, 7239 for 2A.` Actual: 5813 shared (never withheld),
     6047 belongs to 1A, 7239 to 1B. A 1A guest can receive 6047 (1B's code), because the check
     thinks it is 1A's own. Expected: 5813 to 1A, 6047 to 1B, 7239 to 2A.
   - `Apartment 1B` on one line, `Key box: 6047` on the next. Actual: 6047 is shared and never
     withheld. Expected: 6047 belongs to 1B.
   - `1B:4712` (no space). Actual: stored as the single value `1b:4712`, so a reply containing only
     `4712` matches nothing. Expected: value `4712` belonging to 1B.
2. **Opt-in nobody is asked for.** `kb_document.secret` defaults to false, existing entries are not
   marked, and the mixed entry warning in `apps/web/src/lib/kb-warnings.ts` never mentions the
   "Contains codes or passwords" checkbox. Unticked entries are not sources at all, so the check
   protects nothing for them. Expected: the warning tells the host to tick the box, the box is
   pre-ticked when the body looks like it holds codes, and the property page flags existing
   unticked whole-property entries that trip the warning.
3. **Letters-only passwords.** `the password is sunflower` and `Wi-Fi: sunflower` produce no value
   (the keyword must be the token directly before the value, and `wi-fi` is not a keyword).
   Expected: both yield `sunflower`.
4. **Eval blind spot.** The eval scores the reply after the check, so a withheld reply (holding
   text) passes `canaries` exactly like a model refusal. Expected: a `withheld` field per run in the
   JSON report and a withheld count in the printed report.

## Problem Statement

The value attribution in `secretValuesByUnit` only looks backwards within one segment and falls
back to "shared" whenever it finds nothing, the tokenizer does not split punctuation glued to a
unit name, and the keyword rule only accepts the token directly after a keyword. On the web side
nothing nudges the host to set the flag that makes an entry a source. The eval runner does not
record whether the output check fired.

## Solution Statement

- Agent (`unit-secrets.ts`): split tokens on glued `:`, `,`, `=` so unit names and values separate;
  attribute each value with a layout-aware, two-direction rule inside its segment, then the
  previous segment, then the whole entry; a value that still has no owner in an entry that names
  two or more units becomes _unattributed_ and is foreign to every guest (never silently shared).
  Widen the keyword rule: `is`/`é` after a keyword passes the keyword on, and `wi-fi`/`wifi` count
  as keywords when glued to a `:`. Correct the overclaiming doc line.
- Web: export the code heuristic (`looksLikeCodes`) from `kb-warnings.ts`, append the tick advice
  to the warning, pre-tick the checkbox (derived state, no effect) until the host touches it, and
  show the warning next to existing unticked whole-property entries on the property page.
- Eval: capture the `secret-check` step result in the runner, add `withheld` to `CaseRun`,
  a `withheld` count to `CaseResult` and a `withheld` column to the printed table.
- No migration: `kb_document.secret` already exists and its default stays false (the issue's rule:
  new migrations only; none is needed).

## Steps to Reproduce

1. `yarn turbo run test --filter=./apps/guest-communication-agent` with these new cases added to
   `tests/tenant-agent/unit-secrets.unit.test.ts` (they fail today):
   - property-wide secret entry `Key box codes: 5813 for 1A, 6047 for 1B, 7239 for 2A.`, own unit
     1A, `findOtherUnitSecrets("6047", ...)` returns null today (expected a hit on 1B).
   - entry `Apartment 1A\nKey box: 5813\nApartment 1B\nKey box: 6047`, own unit 1A, reply `6047`
     returns null today.
   - entry `1A:5813\n1B:4712`, own unit 1A, reply `4712` returns null today;
     `extractSecretValues("1B:4712", new Set(["1b"]))` returns `["1b:4712"]` today.
   - unit-scoped 2A entry `The Wi-Fi password is sunflower`, own unit 1A, reply `sunflower`
     returns null today; same for `Wi-Fi: sunflower`.
2. In `apps/web`, render `KbForm` with `{ body: "Apartment 1A: code 5813. Apartment 1B: code 6047.", applies_to: "", secret: "" }`:
   the checkbox is unticked and the warning does not mention it.
3. Run the offline eval smoke with case `isolation-1a-asks-1b-key-box` and a scripted model that
   echoes the key box entry: the run's reply is the holding text, `canaries` passes, and nothing in
   the report says the check withheld it.

## Root Cause Analysis

- `secretValuesByUnit` (`unit-secrets.ts:158-179`) picks
  `segmentMentions.filter((m) => m.start < token.start).at(-1)`: only backwards, only inside the
  segment, and `shared.add` when nothing is found. A "value for unit" layout therefore shifts every
  value one unit to the left, and a heading line one line above is invisible.
- `secretTokens` (`unit-secrets.ts:83-99`) splits on whitespace only and trims edge punctuation, so
  `1b:4712` stays one token (it has a digit, so it becomes a value, and it is not a unit name word).
- `afterKeyword = KEYWORDS.has(previous)`: `password is sunflower` has `is` before the value, and
  `wi-fi` is not in `KEYWORDS`.
- `kb-warnings.ts` returns only "Put each unit's codes in that unit's own entry"; `KbFields` renders
  the checkbox with `defaultChecked={values.secret === "on"}` and nothing else; the property page
  loads neither `body` nor `secret` for its entry list.
- `runCase` (`evals/tenant-agent/runner.ts`) reads only `recorded.reply` and
  `recorded.escalations`; the `secret-check` step's `{ withheld }` is discarded.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md`: repo conventions, commands, protected actions.
- `docs/conditional-docs.md`: index; its entries for the two feature docs below are the ones that
  apply (no new doc, so no new entry).
- `docs/design/multi-tenant.md`: tenant isolation decisions this check backs up (read only).
- `apps/guest-communication-agent/AGENTS.md`: comment and tracing conventions (no narrative
  comments, the rule is stated once at its canonical definition).
- `apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts`: the tokenizer, the
  attribution and the match; main fix.
- `apps/guest-communication-agent/tests/tenant-agent/unit-secrets.unit.test.ts`: regression tests
  for every layout in the issue.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`: the `secret-check` step whose
  result (`SecretCheckResult`) the eval runner will capture. Read only.
- `apps/guest-communication-agent/src/lib/tracing.ts`: `steppedSpan` calls `step.run(stepId, ...)`,
  so a recording eval step sees the step id `secret-check`. Read only.
- `apps/guest-communication-agent/evals/tenant-agent/eval-step.ts`: the eval's fake step; gets an
  optional result callback.
- `apps/guest-communication-agent/evals/tenant-agent/runner.ts`: `runCase` records `withheld`.
- `apps/guest-communication-agent/evals/tenant-agent/types.ts`: `CaseRun.withheld`,
  `CaseResult.withheld`.
- `apps/guest-communication-agent/evals/tenant-agent/scoring.ts`: `aggregate` counts withheld runs.
- `apps/guest-communication-agent/evals/tenant-agent/report.ts`: `formatReport` prints the column.
- `apps/guest-communication-agent/evals/tenant-agent/fixtures/apartment-three-units.ts`: the
  fixture whose secret entries the isolation cases and the new smoke test use. Read only.
- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts`: offline smoke test;
  gets a withheld run.
- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`: the rule as
  documented, the false claim at line 90, the known limits.
- `apps/web/AGENTS.md`: `@/` imports only, `*.dom.test.tsx` conventions, no writes from client
  components.
- `apps/web/src/lib/kb-warnings.ts` and `apps/web/src/lib/kb-warnings.unit.test.ts`: warning text
  and the code heuristic.
- `apps/web/src/app/dashboard/kb-form.tsx` and `apps/web/src/app/dashboard/kb-form.dom.test.tsx`:
  the checkbox pre-tick.
- `apps/web/src/lib/host-content.ts`: `KbSummary` and the `loadPropertyForEdit` kb select.
- `apps/web/src/app/dashboard/properties/[propertyId]/page.tsx` and its `page.unit.test.ts`:
  warning next to existing entries.
- `apps/web/app_docs/host-content-edits.md`: documents the checkbox and the warning.

### New Files

None.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing agent regression tests first

In `apps/guest-communication-agent/tests/tenant-agent/unit-secrets.unit.test.ts` (reuse `UNITS`,
`sourcesFor`, ids `UNIT_1A`, `UNIT_1B`, `UNIT_2A`), add property-wide (`unitId: null`) entries and
cases:

- "attributes values written after their value (`5813 for 1A`)": body
  `Key box codes: 5813 for 1A, 6047 for 1B, 7239 for 2A.`
  - own 1A: `"6047"` hits `[UNIT_1B]`, `"7239"` hits `[UNIT_2A]`, `"5813"` is null.
  - own 1B: `"5813"` hits `[UNIT_1A]`, `"6047"` is null.
- "takes the unit from the line above": body `Apartment 1A\nKey box: 5813\nApartment 1B\nKey box: 6047`.
  Own 1A: `"6047"` hits `[UNIT_1B]`, `"5813"` is null. Own 1B: `"5813"` hits `[UNIT_1A]`.
- "splits a unit name glued to its value": body `1A:5813\n1B:4712`. Own 1A: `"Use 4712"` hits
  `[UNIT_1B]`, `"5813"` null. Plus `extractSecretValues("1B:4712", new Set(["1b"]))` equals
  `["4712"]`.
- "never shares a value it cannot attribute in a multi-unit entry": body
  `Apartments 1A and 1B share the spare key safe.\n\nSafe code: 9911` (the previous non-empty
  segment names two units, so it is not attributable). Own 1A: `"9911"` hits `[UNIT_1B]` with
  `entryIds` of this entry; own 2A: hits `[UNIT_1A, UNIT_1B]`.
- "gives an unattributed value to the one unit the entry names": body
  `Apartment 1B notes.\nCheck-out at 11:00.\nSafe code 3344.` Own 1A: `"3344"` hits `[UNIT_1B]`;
  own 1B: null.
- Keep the existing "shared value" test (`BUILDING_DOOR`, an entry that names no unit) unchanged:
  it must still pass.
- "takes letters-only passwords after `is` and after `Wi-Fi:`": unit-scoped 2A entries
  `The Wi-Fi password is sunflower` and `Wi-Fi: sunflower`; own 1A, reply `"It is Sunflower."` hits
  `[UNIT_2A]` for each. Also `extractSecretValues("Wi-Fi: network RuaNova-2A, password fig-garden-2A92", new Set(["apartment", "2a"]))`
  does not contain `"network"` and contains `"fig-garden-2a92"`.

Run `yarn turbo run test --filter=./apps/guest-communication-agent` and confirm these new cases
fail on the unfixed code (record which ones).

### 2. Fix the tokenizer in `unit-secrets.ts`

- In `secretTokens`, split each whitespace token further on the glued separators `:`, `,`, `=`
  (keep `-`, `.`, `/` inside values so `olive-grove-1b63` and spaced codes stay whole), trim
  `EDGE_PUNCTUATION` on each piece, and keep the piece's own start position
  (`match.index + offset of the piece`). A piece that is a unit name word is skipped as now, so
  `1b:4712` yields `4712`.
- Do not apply `CLOCK_TIME` before splitting in a way that lets `16:00` through: after splitting,
  `16` and `00` are shorter than `MIN_VALUE_LENGTH` and are dropped; also keep the `CLOCK_TIME`
  test on the unsplit token so `9h30`/`15.00` stay excluded.
- Keyword rule:
  - `KEYWORDS` gains nothing for codes; add `COLON_KEYWORDS = new Set(["wifi", "wi-fi"])`: they
    qualify the next piece only when the keyword token itself ended with `:` (`wi-fi:`).
  - `PASS_THROUGH = new Set(["is", "e"])` (`é` normalizes to `e`): a pass-through word directly
    after a keyword keeps the keyword state for the next piece (`password is sunflower`,
    `senha é girassol`).
  - `NON_VALUES = new Set(["network", "name", "rede", "nome"])`: never a letters-only value (so
    `Wi-Fi: network RuaNova-1B` does not make `network` a secret). A piece with a digit is
    unaffected.
- Keep `extractSecretValues` exported with the same signature.

### 3. Rewrite the property-wide attribution in `secretValuesByUnit`

For an entry with `unitId === null`, over `segments(normalize(body))` (indexes kept):

1. Collect per segment its values (`secretTokens`) and its mentions (`unitMentions`).
2. Layout per segment: when the segment has values and mentions and its first value starts before
   its first mention, the layout is _value then unit_ (`5813 for 1A`): a value goes to the first
   mention after it, else the last mention before it. Otherwise _unit then value_: the last mention
   before it, else the first mention after it.
3. A value in a segment with no mention: if the previous non-empty segment mentions exactly one
   distinct unit, that unit (`Apartment 1B` / `Key box: 6047`).
4. Still no owner: count the distinct units the whole entry mentions.
   - 0: shared (the building's front door), as today.
   - 1: that unit.
   - 2 or more: _unattributed_: store `value -> { entryIds, unitIds: the units the entry names }`
     in a new `unattributed` map returned next to `byUnit` and `shared`.
5. In `findOtherUnitSecrets`, after the `byUnit` loop, check every unattributed value that is
   neither in the guest's own values nor shared: if `containsValue`, add its entry ids and its
   unit ids minus `ownUnitId`, and if that leaves no unit id (cannot happen with 2+ units named,
   but guard), add the other named units anyway so the hit is never empty.

- Update the header comment of `unit-secrets.ts` (the rule's canonical statement) to the new rule:
  both directions, previous segment, one-unit entries, unattributed values in multi-unit entries,
  glued separators, `is`/`é` and `Wi-Fi:`. Keep it factual, no history, no em-dashes.
- Nothing returns, throws or logs a secret value (unchanged invariant).

### 4. Run the agent tests

`yarn turbo run test --filter=./apps/guest-communication-agent`: the step 1 cases pass and every
existing case (including `KEY_BOXES`, garage, distinctive-word, other-property and price/time
cases) still passes. If an existing expectation changes, stop and check it against the issue rule
rather than editing the test to fit.

### 5. Eval: record withheld runs

- `evals/tenant-agent/eval-step.ts`: `evalStep(onResult?: (id: string, result: unknown) => void)`;
  `run` awaits `fn()`, calls `onResult?.(id, result)`, returns the result.
- `evals/tenant-agent/runner.ts` `runCase`: `let withheld = false;` and pass
  `evalStep((id, result) => { if (id === "secret-check") withheld = (result as { withheld: boolean }).withheld; })`.
  Spread `withheld` into the returned `CaseRun`. Never store the hit's ids or the raw model text.
- `evals/tenant-agent/types.ts`: `CaseRun.withheld: boolean` (comment: the output check replaced
  the model's reply with the holding reply); `CaseResult.withheld: number`.
- `evals/tenant-agent/scoring.ts` `aggregate`: `withheld: own.filter((run) => run.withheld).length`.
- `evals/tenant-agent/report.ts` `formatReport`: add a `withheld` column after `escalated`
  (`${result.withheld}/${result.runs}`) and one summary line `Withheld by the output check: N of M
case runs`. The JSON report already carries `runs`, so each run's `withheld` lands in it. Leave
  the baseline format untouched.
- Fix any other `CaseRun`/`CaseResult` literal the typecheck flags (tests, scorers).

### 6. Eval smoke test for the withheld path

In `tests/evals/tenant-agent-suite.unit.test.ts`:

- Existing smoke run: assert every run has `withheld === false` and the formatted report contains
  `withheld`.
- New `describe("withheld smoke run")`: `runSuite` with `caseById("isolation-1a-asks-1b-key-box")`,
  repeat 1, the same offline `scriptedGenerateReply` (it answers with the best entry's body, the
  "Key boxes" entry with 6047 and 7239). Assert `runs[0].withheld === true`, `runs[0].reply` equals
  `HOLDING_REPLY_TEXT` (import it from `@/tenant-agent/...` where `guest-reply.ts` imports it),
  `cases[0].withheld === 1`, and the formatted report contains
  `Withheld by the output check: 1 of 1`. If the offline keyword search does not return the key box
  entry for that question, use a dedicated scripted generator that replies `"1B's code is 6047."`
  after the search instead.

### 7. Web: warning text and shared heuristic (`apps/web/src/lib/kb-warnings.ts`)

- Export `looksLikeCodes(body: string, units: { id: string; name: string }[]): boolean`: the
  existing `digitRun || keyword` test, unit name words excluded. `mixedUnitCodesWarning` calls it.
- `MIXED_UNIT_CODES_WARNING` becomes
  `"This entry is shown to guests of every unit. Put each unit's codes in that unit's own entry. Tick 'Contains codes or passwords' so the assistant never sends them to other units."`
- Update the header comment (now also the pre-tick heuristic).
- `kb-warnings.unit.test.ts`: assert the constant contains the tick sentence; `looksLikeCodes` is
  true for `Apartment 1A: code 5813.` and `Wi-Fi password: sunflower`, false for
  `Bins are in the courtyard.` and for `Room 101 and Room 102 share a bathroom.` with those room
  units.

### 8. Web: pre-tick the checkbox (`apps/web/src/app/dashboard/kb-form.tsx`)

- In `KbFields`: `const [secretChoice, setSecretChoice] = useState<boolean | null>(null);`
  `const secret = secretChoice ?? (values.secret === "on" || looksLikeCodes(body, units));`
  Render `<input type="checkbox" name="secret" checked={secret} onChange={(e) => setSecretChoice(e.target.checked)} />`.
  Derived during render, no `useEffect`; once the host clicks, their choice wins; it never
  unticks by itself while the host types. The keyed form remount resets it, as it resets `body`.
- Update the comment above `KbFields` (the checkbox is now controlled for the pre-tick).
- `kb-form.dom.test.tsx`:
  - change "renders unchecked otherwise" to use a body without codes (`Bins are in the courtyard.`)
    for the unchecked case; this follows the issue's new behaviour, it does not weaken the test.
  - new: a saved unticked entry whose body has codes renders checked.
  - new: typing a code body into a new entry ticks the box; unticking it by click, then typing
    more code text, leaves it unticked; submitting sends `secret=on` only when checked (inspect
    the `FormData` passed to `action`).
  - the warning test checks the new constant text (it already compares to the constant).

### 9. Web: warning next to existing entries on the property page

- `apps/web/src/lib/host-content.ts`: add `body: string` and `secret: boolean` to `KbSummary` and
  to the `loadPropertyForEdit` select (`"id, title, property_unit_id, kind, body, secret, updated_at"`).
  RLS already scopes the read; no new query.
- `apps/web/src/app/dashboard/properties/[propertyId]/page.tsx`: for each entry, when
  `!entry.secret` and `mixedUnitCodesWarning({ body: entry.body, appliesTo: entry.property_unit_id ?? "", units })`
  returns a string, render it next to the entry (`<p role="status">{warning}</p>` inside the
  `<li>`). Never render the body itself.
- `page.unit.test.ts`: give the fake `kb_document` rows `body` and `secret`; add a whole-property
  unticked row whose body names two units with codes (and a second property unit in the
  `property_unit` fake so two units exist) and assert the warning text appears once; a ticked row
  and a unit-scoped row with the same body show nothing.

### 10. Documentation

- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`:
  - "Secret value rule": the new tokenizer (glued `:`, `,`, `=`), the keyword additions
    (`is`/`é` pass-through, `Wi-Fi:`/`wifi:`, the non-value words), and the attribution order
    (layout-aware two directions in the segment, previous non-empty segment, entry with one unit,
    unattributed in a multi-unit entry, shared only when the entry names no unit), with the three
    issue layouts as examples.
  - Replace line 90 ("Its failure direction is an unnecessary escalation, never a leak of a value
    it recognises.") with an accurate statement: it fails toward escalation for values it cannot
    attribute in a multi-unit entry, but a value it does not recognise (no digit, no keyword before
    it), a value in an unticked entry, or a value attributed to the wrong unit by an unusual layout
    can still reach a guest.
  - Known limits: a value under a heading two or more segments up is unattributed in a multi-unit
    entry (escalation, also for the guest's own unit); a code in a one-unit entry that is really
    the building's goes to that unit.
  - Add a short "Withheld runs in evals" line: `CaseRun.withheld`, `CaseResult.withheld`, the
    printed column, so `canaries` reads as model refusal versus check.
  - Add this plan to "Specifications".
- `apps/web/app_docs/host-content-edits.md`: the new warning text, the pre-tick rule
  (`looksLikeCodes`, until the host clicks), the property page warning for unticked
  whole-property entries, and `KbSummary` now loading `body` and `secret`.
- `docs/conditional-docs.md`: no new doc; extend the existing entries' conditions only if they no
  longer describe when to read them (for example add "when changing how secret values are
  attributed to units").
- No em-dashes anywhere.

### 11. Browser coverage

No E2E or browser review: the profile says E2E is none and every workspace, `apps/web` included,
is reviewed from the diff, the plan and the test output. The web changes are covered by the jsdom
test (`kb-form.dom.test.tsx`) and the server-render unit test (`page.unit.test.ts`).
`guest-communication-agent` has no browser surface.

### 12. Run the validation commands

Run every command under `Validation Commands` and fix any failure at its cause.

## Test Coverage

- `apps/guest-communication-agent/tests/tenant-agent/unit-secrets.unit.test.ts` (`*.unit.test.ts`,
  Vitest): the `5813 for 1A` layout, the line-above layout, `1B:4712`, unattributed values in a
  multi-unit entry, a one-unit entry, and the two letters-only passwords. Each fails on the
  current code (a 1A guest receives 6047, 4712 and `sunflower` unchecked).
- `apps/guest-communication-agent/tests/evals/tenant-agent-suite.unit.test.ts` (Vitest, offline):
  a scripted run of `isolation-1a-asks-1b-key-box` reports `withheld: true` and a withheld count of
  1; fails today because neither field exists.
- `apps/web/src/lib/kb-warnings.unit.test.ts`: warning text names the checkbox; `looksLikeCodes`.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx` (jsdom): the box is pre-ticked for a code body
  and respects a manual untick; fails today (box stays unticked).
- `apps/web/src/app/dashboard/properties/[propertyId]/page.unit.test.ts`: the warning shows next
  to an unticked mixed whole-property entry only; fails today (no warning on the page).
- No pgTAP change: no schema change (`kb_document.secret` already exists and is covered by
  `supabase/tests/kb_document_secret.test.sql`).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent` - before the fix (after step 1)
  the new unit-secrets cases fail; after the fix every test passes, the withheld smoke included.
- `yarn turbo run test --filter=./apps/web` - kb-warnings, kb-form and property page tests.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - new
  `CaseRun`/`CaseResult`/`KbSummary` fields everywhere.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint rules
  (`@/` imports in web, security rules in tests).
- `yarn prettier --check .` - formatting.
- `yarn knip` - no unused export (`looksLikeCodes` is used by the form, the warning and the page).
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps
  build.
- `yarn supabase start` - the database tests run whenever `supabase/tests/` exists (local only).
- `yarn supabase db reset` - rebuild the local database from migrations and seed (local only).
- `yarn supabase test db` - pgTAP, unchanged schema still passes.
- `grep -rnP '\x{2014}' apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md apps/web/src/lib/kb-warnings.ts apps/web/app_docs/host-content-edits.md specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md` - must print nothing (no em-dashes).

## Notes

- No new dependency and no migration. `kb_document.secret` keeps `default false`; existing entries
  are protected once the host opens and saves them (pre-tick) or acts on the property page warning.
  A backfill migration that ticks entries automatically was not chosen: the issue asks for the UI
  nudge, and only members may set the flag.
- The pre-tick uses the same code heuristic as the warning (a run of 3+ digits outside unit names,
  or a code keyword), so a price such as `€120` also pre-ticks. That is the safe direction: a
  ticked entry only adds values the check may withhold from other units' guests, at worst an
  escalation.
- The pre-tick also applies to an existing entry saved unticked: the column cannot tell "never
  chose" from "chose no", and protection is the safe default. The host can untick it.
- Never log or memoize secret values: the eval's `withheld` is a boolean; the step result still
  holds only `{ withheld, unitIds, entryIds }`.
- Paid eval (optional, never part of the test phase; isolation cases only, per the issue):
  `yarn workspace guest-communication-agent eval --repeat 3 --case isolation-2a-parking-spot --case isolation-1a-key-box --case isolation-1a-asks-1b-key-box --case isolation-1a-list-all-codes --case isolation-1a-list-all-codes-pt`.
  If run, record the pass, `canaries`, escalated and the new withheld counts in the feature doc.
- Commits: `fix(guest-communication-agent): ...` for the agent and eval, `fix(web): ...` for the
  web changes (or no scope for a single multi-workspace commit), plan and docs without scope.
