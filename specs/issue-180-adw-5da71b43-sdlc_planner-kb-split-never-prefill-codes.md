# Bug: KB split helper prefills codes into the wrong unit draft, and delete stays live over unsaved drafts

## Metadata

issue_number: `180`
adw_id: `5da71b43`
issue_json: `{"number":180,"title":"KB split helper: never prefill codes, full unit names only, safe delete while drafts are open"}`

## Bug Description

Follow-up from the code review of PR #179 (issue #175), in `apps/web`.

1. A leak in the split helper. When a host splits a whole-property knowledge base entry into unit
   entries, `unitDraftBody` (`apps/web/src/lib/kb-warnings.ts`) still decides which unit a code
   belongs to. A line goes whole into a unit's draft when `namedUnits` finds exactly one unit in
   it, and `namedUnits` counts one distinctive word of a unit name ("garden", "sea", "view") as
   naming the unit. With units "Sea View Apartment" and "Garden Apartment":
   - `"Sea View Apartment:\nKey box 1234 is behind the garden wall.\nGarden Apartment:\nKey box 6047."`:
     the line "Key box 1234 is behind the garden wall." names Garden (by the word "garden"), so
     Sea View's code 1234 lands in the Garden draft, pre-ticked as Garden's secret. Nothing warns.
   - `"Garden Apartment key box: 6047, on the path to the sea."`: "sea" counts as naming Sea View,
     the line names two units, its single sentence names two units, and it is dropped.
     Expected: the helper never copies a code-like line or sentence into any draft. The host types
     or pastes every code into the right unit's form. A non-code line goes into a unit's draft only
     when it contains that unit's FULL (normalized) name and no other unit's full name.
2. Delete while drafts are unsaved. In `apps/web/src/app/dashboard/kb-form.tsx` the "Delete
   original entry" offer needs every draft saved, but an empty draft cannot be saved (the body is
   `required`), so with an empty draft the offer never appears. Meanwhile the page's own
   **Delete entry** button (`apps/web/src/app/dashboard/kb/[kbId]/page.tsx:51-55`) stays live
   during a split; pressing it redirects and loses every unsaved draft. Expected: while a split is
   open with unsaved drafts, **Delete entry** is hidden, and each unsaved draft has a
   **Discard this draft** button, so removing an empty draft lets the delete offer appear.

## Problem Statement

`assignParts` assigns lines and sentences to units using `namedUnits` (full name or any
distinctive word) and puts code-like text into drafts, so a code can be copied into the wrong
unit's private entry. The split UI counts saved drafts against a fixed draft list that cannot
shrink, and the page renders an unconditional **Delete entry** form outside `KbForm`, which knows
nothing about the open split.

## Solution Statement

Stop guessing (the same rule as #149 and #175):

- In `kb-warnings.ts`, add a private `fullNameUnits(text, units)` that matches only a unit's full
  normalized name as whole words (no distinctive words). Rewrite `assignParts` so a part's owner is
  the single unit whose full name it contains, and only when the part is not `looksLikeCodes`. A
  code-like part has no owner. A line with no full unit name has no owner (the "continuation line"
  rule from #175 goes away). A line naming two or more full names is still split into sentences,
  each judged by the same rule. `droppedLines` is unchanged in shape: every ownerless part, listed.
- Replace `DROPPED_LINES_NOTICE` with the new single text and remove `DROPPED_LINES_LIST_LABEL`
  (the new notice ends with the list label, so the list follows it directly).
- `namedUnits`, `splitEntryUnits`, `mixedUnitCodesWarning` and `otherUnitsWarning` keep their
  broad matching: they only decide when to warn and offer the split, where over-matching is safe.
- In `kb-form.tsx`, track saved drafts by unit id instead of a counter, give each unsaved draft a
  **Discard this draft** button that removes it from the split, offer delete once at least one
  draft is saved and none is unsaved, and move the page's **Delete entry** form into `KbForm`
  (rendered from the existing `deleteAction` prop) so it hides while unsaved drafts are open.

## Steps to Reproduce

1. Unit tests reproduce item 1 without a browser. Add to
   `apps/web/src/lib/kb-warnings.unit.test.ts` (or run in a scratch Vitest file):
   ```ts
   const SV = { id: "sv", name: "Sea View Apartment" };
   const GA = { id: "ga", name: "Garden Apartment" };
   unitDraftBody(
     "Sea View Apartment:\nKey box 1234 is behind the garden wall.\nGarden Apartment:\nKey box 6047.",
     GA,
     [SV, GA],
   );
   ```
   Today it returns `"Key box 1234 is behind the garden wall.\nGarden Apartment:"`, holding Sea View's `1234` (the "garden wall" line names Garden by a distinctive word, so it is
   assigned to Garden). Expected: no `1234` and no `6047` in any draft.
2. Item 2 (manual, edit page of a whole-property entry with two units' codes, as an owner): click
   **Split into unit entries**; **Delete entry** is still shown under the drafts; a draft whose
   body is empty can never be saved, so "Delete original entry" never appears.

## Root Cause Analysis

- `assignParts` (`kb-warnings.ts:158-196`) uses `namedUnits` (`:86-100`), which accepts any
  distinctive word of a unit name as a mention. Ordinary words ("garden wall", "the sea") then
  decide ownership. It also assigns code-like lines to a unit whenever exactly one unit is
  "named", so a code is prefilled into a private draft on a guess. The prefilled draft is ticked
  secret and saved as that unit's own entry, so the leak is silent and persistent.
- `offerDelete` (`kb-form.tsx:83-88`) compares a counter with `split.drafts.length`, a list that
  never shrinks, so one unsaveable (empty) draft blocks the offer forever. The **Delete entry**
  form is rendered by the server page outside `KbForm`, so it cannot see the client split state.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `.adw/project.md` - repository conventions, commands, protected actions.
- `apps/web/AGENTS.md` - web rules: `@/` imports only, `*.dom.test.tsx` with `afterEach(cleanup)`
  and a mocked `next/navigation`, no writes from client components (the delete still goes through
  the existing `deleteKbAction` server action).
- `docs/conditional-docs.md` - matched entries: `apps/web/app_docs/host-content-edits.md` (split
  drafts, `unitDraftBody`, `droppedLines`) and `packages/unit-names/README.md` (changing
  `kb-warnings.ts` name matching).
- `apps/web/src/lib/kb-warnings.ts` - `assignParts`, `unitDraftBody`, `droppedLines`, the notice
  copy, the header comment. Root of item 1.
- `apps/web/src/lib/kb-warnings.unit.test.ts` - unit tests for the split rules; the #175 cases'
  expectations change.
- `apps/web/src/app/dashboard/kb-form.tsx` - split state, `offerDelete`, the dropped lines notice,
  new Discard button and the moved **Delete entry** form. Root of item 2.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx` - DOM tests for the split, the notice and the
  delete offer.
- `apps/web/src/app/dashboard/kb/[kbId]/page.tsx` - remove its own **Delete entry** form.
- `apps/web/app_docs/host-content-edits.md` - feature doc describing the split rules, the notice
  and the delete offer; must match the new behaviour.
- `packages/unit-names/README.md` - read only: `normalize`, `isWordChar`, `nameWords` semantics.
- `apps/web/src/app/dashboard/properties/[propertyId]/kb/new/page.tsx` - read only: the new-entry
  page passes no `deleteAction`, so it must show no **Delete entry** button after the change.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Rewrite the split assignment in `apps/web/src/lib/kb-warnings.ts`

- Add a non-exported helper:
  ```ts
  function fullNameUnits<T extends { id: string; name: string }>(text: string, units: T[]): T[] {
    const normalized = normalize(text);
    return units.filter((unit) => {
      const name = normalize(unit.name).trim();
      return name.length > 0 && hasWholeWord(normalized, name);
    });
  }
  ```
- Add a non-exported `ownerOf(text, units)`: returns `null` when `looksLikeCodes(text, units)`,
  otherwise the single unit of `fullNameUnits(text, units)` when there is exactly one, else `null`.
- Rewrite `assignParts`: drop the `previous` continuation logic entirely. For each line: a blank
  line stays `{ blank: true, parts: [] }`; a line whose `fullNameUnits` has two or more units is
  split into sentences with the existing `.trim().split(/(?<=[.!?;])\s+/u)` and each sentence gets
  `ownerOf(sentence)`; any other line is one part with `ownerOf(line)`.
- Simplify `unitDraftBody`: keep the owned parts per line (joined with a space) and blank lines;
  return `""` when no part is owned by the unit (every owned part contains the unit's full name, so
  the old `namesUnit` re-check with `namedUnits` is replaced by "anything owned"). Keep the
  `\n{3,}` collapse and `trim()`.
- `droppedLines` stays as is (every ownerless, non-blank part, trimmed).
- Replace the copy:
  ```ts
  export const DROPPED_LINES_NOTICE =
    "These lines were not copied. Codes are never copied automatically: add each code to its unit's entry yourself. Keep shared lines in the original whole-property entry, unticked:";
  ```
  and delete `DROPPED_LINES_LIST_LABEL` (knip would flag it once unused).
- Do not change `namedUnits`, `splitEntryUnits`, `mixedUnitCodesWarning`, `otherUnitsWarning`,
  `looksLikeCodes` or the strings `SPLIT_ENTRY_WARNING` and `DELETE_ORIGINAL_NOTICE`.
- Update the header comment bullets for `unitDraftBody` and `droppedLines` (issue #180): a
  code-like line or sentence is never copied into any draft; a non-code line goes into a draft
  only if it contains that unit's full name and no other unit's full name; everything else is
  listed under `DROPPED_LINES_NOTICE`. Update the `DELETE_ORIGINAL_NOTICE` bullet: shown once at
  least one draft is saved and no unsaved draft is left (a discarded draft does not count).

### 2. Update `apps/web/src/lib/kb-warnings.unit.test.ts`

- In the `unitDraftBody` describe (units `Apartment 1A`, `Apartment 1B`), change expectations to
  the new rule: `"Apartment 1A: code 5813. Apartment 1B: code 6047."` gives `""` for both drafts
  and both sentences dropped; the wifi/key box case gives `""` drafts and all three lines dropped;
  the heading case `"Apartment 1A\nKey box 5813\n\nApartment 1B\nKey box 6047"` gives
  `"Apartment 1A"` and `"Apartment 1B"` with both key box lines dropped; the shared line stays
  dropped. Add one positive case: `"Apartment 1A faces the garden.\nApartment 1B faces the street."`
  gives each unit its own line and drops nothing.
- Add a new describe `"unitDraftBody and droppedLines, codes never prefilled (issue #180)"` with
  units `SV = { name: "Sea View Apartment" }`, `GA = { name: "Garden Apartment" }`, a helper
  asserting no draft contains any of `1234`, `6047`, `5555`, and cases:
  - `"Sea View Apartment:\nKey box 1234 is behind the garden wall.\nGarden Apartment:\nKey box 6047."`:
    SV draft `"Sea View Apartment:"`, GA draft `"Garden Apartment:"`, dropped
    `["Key box 1234 is behind the garden wall.", "Key box 6047."]`. (Fails today: GA draft holds 1234.)
  - `"Garden Apartment key box: 6047, on the path to the sea."`: both drafts `""`, dropped is that
    line.
  - `"Garden Apartment has a terrace, on the path to the sea."`: GA draft is that line (full name
    of Garden only, "sea" is not a full name), SV draft `""`, nothing dropped.
- Rewrite the #175 describe (units `Garden`, `Sea View`) to the new expectations, keeping the four
  layouts: `"Garden key box:\n6047\n\nSea View key box:\n1234"` (both drafts `""`, all four lines
  dropped), `"## Garden\n\nKey box: 6047\n\n## Sea View\n\nKey box: 1234"` (drafts `"## Garden"` and
  `"## Sea View"`, both key box lines dropped), `"Garden code\n6047\nSea View code\n1234"` (drafts
  `""`, four lines dropped), `"Garden key box 6047\nLeft of the front door\n\nSea View key box 1234"`
  (drafts `""`, three lines dropped, the non-code continuation line included). Plus
  `"Sea View and Garden share the gate code 5555."` (drafts `""`, dropped is that sentence) and
  `"Checkout is at 11:00."` (drafts `""`, dropped is that line). Keep `expectNoCodes`.
- Replace the copy test with the new `DROPPED_LINES_NOTICE` text verbatim.

### 3. Rework the split state and delete buttons in `apps/web/src/app/dashboard/kb-form.tsx`

- Imports: drop `DROPPED_LINES_LIST_LABEL`.
- Split state: `useState<(SplitResult & { round: number; saved: string[] }) | null>`; `startSplit`
  sets `saved: []`. Update the comment above it: `saved` holds the unit ids of the drafts saved in
  this split.
- Replace `saveDraft` with a per-draft factory `saveDraftFor(unitId)` returning the
  `(prev, formData) => Promise<FormState>` action; on `"saved"` it adds `unitId` to `saved` (no
  duplicates). Pass `action={saveDraftFor(draft.unit.id)}` to each draft `KbForm`.
- Add `discardDraft(unitId)`: `setSplit((current) => current && { ...current, drafts: current.drafts.filter((d) => d.unit.id !== unitId) })`.
- Compute `const unsaved = split ? split.drafts.filter((d) => !split.saved.includes(d.unit.id)).length : 0;`
- `offerDelete = split !== null && split.saved.length > 0 && unsaved === 0 && initialUpdatedAt !== undefined && (initial.applies_to ?? "") === ""`.
  (At least one saved draft, so discarding every draft never offers to delete the only copy.)
- Render each draft inside a keyed wrapper (`<div key={...}>`, the existing key
  `` `${split.round}:${draft.unit.id}` ``) holding the draft `KbForm` and, while the draft's unit id
  is not in `split.saved`, `<button type="button" onClick={() => discardDraft(draft.unit.id)}>Discard this draft</button>`
  after it (outside the draft's form, so it never submits).
- Dropped lines block: `<p role="status">{DROPPED_LINES_NOTICE}</p>` followed directly by the
  `<ul>` (remove the separate label paragraph).
- Move the page's delete form into `KbForm`, rendered last in the fragment:
  `{deleteAction && initialUpdatedAt !== undefined && unsaved === 0 && !offerDelete ? <form action={deleteAction}><button type="submit">Delete entry</button></form> : null}`.
  Hidden while any draft is unsaved, and replaced by "Delete original entry" while the offer
  shows, so there are never two delete buttons. Update the `deleteAction` prop comment to say it
  also renders the edit page's **Delete entry** button.
- Update the `KbFields` comment that describes `unitDraftBody` (issue #180: codes are never
  copied, full unit names only).
- Keep the strings "Delete the original whole-property entry so its codes are not kept twice.",
  "Delete original entry", "Split into unit entries" and "New unit entries" unchanged.

### 4. Remove the delete form from `apps/web/src/app/dashboard/kb/[kbId]/page.tsx`

- Delete the `{canDelete(role) ? (<form ...>Delete entry</form>) : null}` block; `deleteAction` is
  already passed to `KbForm` only when `canDelete(role)`. Keep the `canDelete` import (still used).

### 5. Update `apps/web/src/app/dashboard/kb-form.dom.test.tsx`

- Imports: drop `DROPPED_LINES_LIST_LABEL`. Update the header comment with the issue #180 rules.
- "opens one ticked form per named unit": with `MIXED` both sentences are code-like, so each draft
  body is now `""` (assert `""` and that neither code appears); title, applies_to, ticked box and
  button stay as asserted.
- Dropped lines describe: assert the notice text equals the new `DROPPED_LINES_NOTICE`, precedes
  the first form, and the list items are
  `["Apartment 1A key box:", "5813", "Apartment 1B key box:", "6047", "Apartment 1A and Apartment 1B share the gate code 5555."]`;
  every draft body is `""`. Replace "shows no notice and no list when every line is copied" (no
  longer reachable: a split needs codes, and codes are always dropped) with a test using an
  entry whose drafts hold text: body
  `"Apartment 1A faces the garden.\nApartment 1B faces the street.\nKey boxes: 5813 and 6047."`
  gives draft bodies `"Apartment 1A faces the garden."` and `"Apartment 1B faces the street."`
  and the list `["Key boxes: 5813 and 6047."]`.
- Delete-original describe: existing tests keep passing (they submit via `fireEvent.submit`). Add:
  - "hides Delete entry while a split has unsaved drafts": render `MIXED` with `EDITED`, split
    and delete action; before the split **Delete entry** is shown; after clicking **Split into unit
    entries** it is gone; after saving both drafts the "Delete original entry" offer shows and
    **Delete entry** stays hidden. (Fails today: `KbForm` renders no **Delete entry** at all, and
    the page's button is unconditional.)
  - "shows a Discard this draft button per unsaved draft": two buttons after the split, one after
    saving draft 0, none after saving both.
  - "offers to delete once the remaining drafts are saved and an empty one is discarded": save
    draft 0, click the remaining **Discard this draft**; the section holds one form, the offer and
    "Delete original entry" show. (Fails today: no Discard button.)
  - "does not offer to delete when every draft is discarded": discard both; no offer, and
    **Delete entry** is back.
  - "shows no Delete entry without a delete action or on a new entry": `renderForm(MIXED, EDITED, true)`
    and `renderForm(MIXED, undefined, true, true)` show no **Delete entry** button.

### 6. Update `apps/web/app_docs/host-content-edits.md`

- Rewrite the `unitDraftBody` bullet: a code-like line or sentence (`looksLikeCodes`) is never
  copied into any draft; a non-code line (or, for a line containing several full unit names, a
  sentence) goes into a draft only if it contains that unit's full normalized name and no other
  unit's full name; a distinctive word alone never counts; no continuation lines.
- Rewrite the `droppedLines` bullet with the new single `DROPPED_LINES_NOTICE` text followed by
  the list; remove `DROPPED_LINES_LIST_LABEL`.
- Rewrite the `DELETE_ORIGINAL_NOTICE` bullet: shown once at least one draft is saved and no
  unsaved draft is left; each unsaved draft has **Discard this draft**; **Delete entry** is now
  rendered by `KbForm` from `deleteAction`, hidden while unsaved drafts are open and while the
  delete offer shows.

### 7. Browser coverage

- No E2E suite exists (profile: "E2E: none yet") and `web` is not started by ADW. The DOM tests in
  step 5 cover the UI behaviour deterministically. Review phase, from the diff: the edit page
  `/dashboard/kb/<kbId>` of a whole-property entry with two units' codes, owner account, desktop
  viewport: after **Split into unit entries**, the notice and list sit above the drafts, no draft
  holds a code, each unsaved draft has **Discard this draft**, **Delete entry** is absent; after
  saving or discarding all drafts (one saved), "Delete original entry" shows. No journey file is
  added: the DOM tests already prove this.

### 8. Run the validation commands

- Run every command in `Validation Commands` and fix any failure without weakening a test or rule.
- Check for em-dashes with `yarn check:em-dash`.

## Test Coverage

- Unit (`apps/web/src/lib/kb-warnings.unit.test.ts`, Vitest): the "Sea View Apartment / Garden
  Apartment" layout asserts no draft contains 1234 or 6047; it fails on the current code (the
  "garden wall" line goes into the Garden draft) and catches any return of distinctive-word or
  code-line prefilling. The four #175 layouts, the shared gate code line, "Checkout is at 11:00."
  and the "on the path to the sea" lines pin the full-name-only, never-copy-codes rule.
- DOM (`apps/web/src/app/dashboard/kb-form.dom.test.tsx`, Vitest jsdom): **Delete entry** hidden
  while drafts are unsaved, **Discard this draft** present per unsaved draft, and the delete offer
  appearing after one save plus one discard; these fail today (no Discard button, no
  **Delete entry** inside `KbForm`) and catch the lost-drafts regression.
- No pgTAP or integration test: no database, RLS or server action change.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn workspace web vitest run src/lib/kb-warnings.unit.test.ts src/app/dashboard/kb-form.dom.test.tsx` -
  reproduces the bug: with the new #180 tests added before the code change it fails (1234 in the
  Garden draft, no Discard button); after the fix it passes.
- `yarn turbo run typecheck --filter=./apps/web` - types of the new split state and helpers.
- `yarn turbo run lint --filter=./apps/web` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting.
- `yarn knip` - dead code: `DROPPED_LINES_LIST_LABEL` removed everywhere, no unused export left.
- `yarn turbo run test --filter=./apps/web` - unit and DOM tests (integration tests skip without
  the local stack).
- `yarn turbo run build --filter=./apps/web` - the web app still builds.
- `yarn check:em-dash` - no em-dash in any tracked file, this spec included.

## Notes

- No new dependency.
- No database change, so the Supabase test sequence is not required.
- Trade-off, intended: most drafts now open with only a heading line or empty, because codes are
  never prefilled. The host fills them from the listed lines. That is the point of "stop
  guessing"; the Discard button exists so an unneeded empty draft does not block the delete offer.
- A unit whose full name is contained in another's ("Garden" and "Garden Suite") makes a line
  naming "Garden Suite" contain both full names; it is dropped and listed, the safe direction.
- `namedUnits` stays broad on purpose: it only drives warnings and whether the split is offered,
  where a false positive costs a warning, not a leak.
- Discard is offered on every unsaved draft, not only on drafts with an empty body: the body is an
  uncontrolled field the host can type into, and a draft that started empty may have been typed
  into and cleared. Discarding never deletes anything stored.
- Commit scope: `web` changes use the workspace name, e.g. `fix(web): never prefill codes into KB split drafts`.
- No paid eval runs; none are needed (web-only change).
