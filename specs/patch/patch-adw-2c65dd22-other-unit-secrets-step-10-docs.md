# Patch: Document the issue #136 secret attribution, pre-tick and withheld eval runs (spec step 10)

## Metadata

adw_id: `2c65dd22`
review_change_request: `Issue #1: Spec step 10 (Documentation) is not implemented. git diff origin/develop --stat shows no change to apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md or apps/web/app_docs/host-content-edits.md. The agent doc still describes the old rule ('a value with no unit mention before it is shared') and the false claim 'Its failure direction is an unnecessary escalation, never a leak of a value it recognises.' The web doc mentions neither the new warning text, the looksLikeCodes pre-tick, the property-page warning, nor KbSummary loading body and secret. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md`
**Issue:** The code changes of issue #136 are in (`unit-secrets.ts`, eval `withheld`, web pre-tick and
property page warning), but neither feature doc was updated. The agent doc still states the old
backwards-only attribution and "shared when no unit mention before it" rule, which now contradicts
the header of `apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts` (which says the rule
is stated once there and in the doc), and keeps the overclaiming "never a leak" sentence. The web doc
lacks the new warning text, the pre-tick, the property page warning and the `KbSummary` fields.
**Solution:** Edit the two feature docs only, describing exactly what the code on this branch does
(the header comment of `unit-secrets.ts` lines 1-21 is the source of truth for the agent rule). No code,
test or migration change.

## Files to Modify

Use these files to implement the patch:

- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`
- `apps/web/app_docs/host-content-edits.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Agent doc, header and "Secret value rule"

In `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`:

- Under `**Specifications:**` append
  `- \`specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md\``and`- \`specs/patch/patch-adw-2c65dd22-other-unit-secrets-step-10-docs.md\``.
- Rewrite the "Secret value rule" bullets to match `unit-secrets.ts` (lines 1-21 and constants
  `KEYWORDS`, `COLON_KEYWORDS`, `PASS_THROUGH`, `NON_VALUES`, `CLOCK_TIME`):
  - Tokenizer: text splits on whitespace and then on a glued `:`, `,` or `=` (`1B:4712` gives `1b`
    and `4712`); `-`, `.` and `/` stay inside a piece; edge punctuation `.,;:!?()[]{}"'«»` is trimmed
    per piece; a whitespace token that is a clock time (`^\d{1,2}[:h.]\d{2}$`) is skipped whole.
  - A secret value is a piece of 4+ characters that is not a word of one of the property's unit
    names and either (a) has a digit or (b) follows a keyword (`code`, `codes`, `password`,
    `passcode`, `pin`, `senha`, `código`, `codigo`, case-insensitive, diacritics stripped).
    Keyword additions: `is` or `é` directly after a keyword passes the keyword on
    (`the password is sunflower`, `senha é girassol`); `wi-fi` and `wifi` are keywords only when a
    `:` is glued to them (`Wi-Fi: sunflower`); a letters-only piece in `network`, `name`, `rede`,
    `nome` is never a value (so `Wi-Fi: network RuaNova-1B` does not make `network` a secret).
  - Unit-scoped entry: unchanged (all values belong to its unit).
  - Property-wide entry, attribution order: segments as before (newlines, and `.`, `;`, `!`, `?`
    followed by whitespace or the end), unit mentions as before (full name or distinctive word).
    1. Inside the segment, layout-aware in both directions: when the segment's first value comes
       before its first unit mention (value then unit), a value goes to the first mention after it,
       else the last before it; otherwise (unit then value) the last mention before it, else the
       first after it.
    2. No mention in the segment: the unit of the previous non-empty segment, when that segment
       names exactly one unit.
    3. Still no owner, by the units the whole entry names: none, _shared_ (the building's front
       door code) and never withheld; one, that unit; two or more, _unattributed_: foreign to
       every guest (the hit lists the named units other than the guest's own).
  - Examples (the three issue layouts): `Key box codes: 5813 for 1A, 6047 for 1B, 7239 for 2A.`
    gives 5813 to 1A, 6047 to 1B, 7239 to 2A; `Apartment 1B` on one line and `Key box: 6047` on the
    next gives 6047 to 1B; `1B:4712` gives the value `4712` to 1B.
  - Foreign values: the other units' values plus the unattributed values, minus the conversation
    unit's own values and minus shared values. The "contains" matching bullet stays as is.
- Keep the sentence on `extractSecretValues` / `findOtherUnitSecrets` (signatures unchanged).

### Step 2: Agent doc, "Known limits" and evals

- Replace "It is a heuristic on purpose: false positives escalate. Its failure direction is an
  unnecessary escalation, never a leak of a value it recognises." with: it is a heuristic on
  purpose; it fails toward escalation for values it cannot attribute in a multi-unit entry, but a
  value it does not recognise (no digit and no keyword before it), a value in an entry not marked
  `secret`, or a value an unusual layout attributes to the wrong unit can still reach a guest.
- Fix the "shared" bullet: a code two units share is never withheld, nor the guest's own unit's
  code, nor a shared value, which now means a value in a property-wide entry that names no unit at
  all (no longer "no unit mention before it").
- Add two limits: a value under a heading two or more segments up is unattributed in a multi-unit
  entry, so it escalates, also for the guest of that heading's own unit; a code in an entry that
  names one unit goes to that unit even if it is really the building's.
- Add a short section "Withheld runs in evals": the runner records the `secret-check` step result
  (`evalStep` result callback in `evals/tenant-agent/eval-step.ts`), `CaseRun.withheld` (boolean,
  the output check replaced the reply with the holding reply), `CaseResult.withheld` (count), the
  `withheld` column after `escalated` in the printed table and the line
  `Withheld by the output check: N of M case runs`, so a passing `canaries` can be read as a model
  refusal versus the check. Only a boolean is recorded, never ids or the model text.
- In "Tests", add to the `unit-secrets.unit.test.ts` line: value-then-unit layout, line-above
  layout, glued `1B:4712`, unattributed and one-unit entries, letters-only passwords after `is` and
  `Wi-Fi:`; and add `tests/evals/tenant-agent-suite.unit.test.ts`: the withheld smoke run of
  `isolation-1a-asks-1b-key-box`.
- In "Prompt and web layers", update the web bullet: the warning now asks the host to tick the box,
  the box is pre-ticked for code-like bodies, and the property page flags existing unticked
  whole-property entries (link to `apps/web/app_docs/host-content-edits.md`).

### Step 3: Web doc

In `apps/web/app_docs/host-content-edits.md`:

- Under `**Specifications:**` append
  `- specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md`.
- In "Codes and passwords in knowledge base entries", update `MIXED_UNIT_CODES_WARNING` to its new
  text: "This entry is shown to guests of every unit. Put each unit's codes in that unit's own
  entry. Tick 'Contains codes or passwords' so the assistant never sends them to other units."
- State that the third condition is the exported `looksLikeCodes(body, units)` in
  `src/lib/kb-warnings.ts` (a 3+ digit run outside unit name words, or a code keyword).
- Add a "Pre-tick" bullet: the checkbox is controlled in `KbFields`; `secretChoice` starts `null`
  and the box shows `secretChoice ?? (values.secret === "on" || looksLikeCodes(body, units))`,
  derived during render, no effect. It ticks while the body looks like codes, until the host clicks
  it; then their choice wins and typing never unticks it. The keyed remount resets it. It also
  applies to an existing entry saved unticked (the column cannot tell "never chose" from "chose no").
  A price such as `€120` also pre-ticks, the safe direction.
- Add a "Property page" bullet: `apps/web/src/app/dashboard/properties/[propertyId]/page.tsx`
  (`existingEntryWarning`) renders the warning as `<p role="status">` inside the entry's `<li>` for
  an entry with `secret = false` that trips `mixedUnitCodesWarning`; ticked and unit-scoped entries
  show nothing; the body is never rendered. `KbSummary` and the `loadPropertyForEdit` select in
  `src/lib/host-content.ts` now load `body` and `secret` (same RLS-scoped query).
- In "Testing", extend the `kb-warnings.unit.test.ts` line (`looksLikeCodes`, tick sentence) and the
  `kb-form.dom.test.tsx` line (pre-tick for a code body, manual untick respected, `secret=on` sent
  only when checked), and add `properties/[propertyId]/page.unit.test.ts` (warning only for an
  unticked mixed whole-property entry).

### Step 4: Format and check

- Run `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md apps/web/app_docs/host-content-edits.md specs/patch/patch-adw-2c65dd22-other-unit-secrets-step-10-docs.md`.
- Confirm no em-dash in either doc.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn knip`
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web`
- `git diff origin/develop --stat -- apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md apps/web/app_docs/host-content-edits.md` - both files listed as changed.
- `grep -nP '\x{2014}|never a leak|no unit mention before it' apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md apps/web/app_docs/host-content-edits.md` - must print nothing.

## Patch Scope

**Lines of code to change:** about 80 lines of Markdown across two docs, no code.
**Risk level:** low
**Testing required:** formatting check, knip and the two workspaces' unit tests to confirm the tree
still passes; the docs must match `unit-secrets.ts`, `kb-warnings.ts`, `kb-form.tsx`, the property
page and the eval `types.ts`/`report.ts` on this branch.
