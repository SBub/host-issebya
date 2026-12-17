# Bug: KB split helper copies unnamed code lines into unit drafts, drops shared lines silently, offers delete-original too early, and the inbox whole-property FAQ with a code shows no warning

## Metadata

issue_number: `175`
adw_id: `8b22b6b3`
issue_json: `{"number":175,"title":"KB split helper: never copy a code-like line without a unit, notice for dropped lines, delete-original only after all drafts, inbox whole-property warning"}`

## Bug Description

Follow-ups from the code review of PR #174 (issue #167), all in `apps/web`.

1. **Split drafts copy another unit's code (a leak).** `unitDraftBody` in
   `apps/web/src/lib/kb-warnings.ts` guesses headings from free text. A unit line that looks like
   codes is never a heading, and a blank line resets the heading, after which a line naming no unit
   is copied into every draft. With units "Garden" and "Sea View", the body
   `"Garden key box:\n6047\n\nSea View key box:\n1234"` gives:
   - Garden draft: `"Garden key box:\n6047\n\n1234"` (holds Sea View's 1234)
   - Sea View draft: `"6047\n\nSea View key box:\n1234"` (holds Garden's 6047)
     The leaked line names no unit, so `otherUnitsWarning` stays silent, and both entries hold both
     codes, so the agent's output check treats each code as the guest's own.
     Expected: a code-like line that names no unit is never copied into any draft, and the host is
     told so above the drafts.
2. **Shared text dropped without notice.** A line naming two units, e.g.
   `"Sea View and Garden share the gate code 5555."`, is dropped from both drafts and the host is
   not told. Expected: the same notice as item 1, plus a list of every dropped line so the host can
   keep them in the original (unticked) whole-property entry.
3. **Delete-original offered too early.** `KbForm` (`apps/web/src/app/dashboard/kb-form.tsx`)
   shows "Delete original entry" after the first draft saves; pressing it redirects and loses the
   other unsaved drafts. Expected: offered only once every draft is saved.
4. **Inbox FAQ switched to Whole property with a code gets no warning.** In `AnswerForm`
   (`apps/web/src/app/dashboard/inbox/answer-form.tsx`), switching "Applies to" to "Whole property"
   unticks the box and shows nothing. Expected: while the FAQ answer looks like codes, "Applies to"
   is "Whole property" and the box is not ticked, show "This answer is shown to guests of every
   unit. Keep it on <unit> if the code is only for that unit." (not blocking).

## Problem Statement

The split helper must stop guessing structure: a line or sentence may enter a unit's draft only
when it names that unit and no other, or when it is a non-code line in the same paragraph directly
continuing such a line. Everything else is left out and listed for the host. The delete offer
must wait for all drafts, and the inbox FAQ must warn about a code answer shared with every unit.

## Solution Statement

- Replace the heading logic in `kb-warnings.ts` with one private pass, `assignParts(body, units)`,
  that gives each line (or, for a line naming two or more units, each sentence) an owner unit or
  `null`:
  - a blank line: no owner, and it ends the paragraph (resets `previous` to `null`);
  - a line naming exactly one unit: owned by that unit (code-like or not); `previous` = that unit;
  - a line naming two or more units: split into sentences (`/(?<=[.!?;])\s+/u`, as today); each
    sentence naming exactly one unit is owned by it, every other sentence has owner `null`;
    `previous` = `null`;
  - a line naming no unit: owned by `previous` only when `previous !== null` and
    `!looksLikeCodes(line, units)`; otherwise owner `null` and `previous` = `null` (so lines after a
    dropped code line do not "directly follow" a unit line any more). A kept line keeps `previous`,
    so consecutive non-code lines in the same paragraph stay with their unit.
- `unitDraftBody(body, unit, units)` keeps its signature: for each line, blank lines are kept (as
  today, for paragraph breaks), and the line's parts owned by `unit` are joined with `" "`; still
  `""` when nothing owned names the unit; still collapses `\n{3,}` and trims.
- New `droppedLines(body, units): string[]`: the trimmed non-empty parts with owner `null`, in
  order. New constant `DROPPED_LINES_NOTICE` = "Some lines with codes did not name a unit and were
  not copied. Add them to the right unit's entry." (exact issue copy, item 1) and
  `DROPPED_LINES_LIST_LABEL` = "Not copied into any unit entry. Keep shared lines in the original
  whole-property entry, unticked:" (item 2).
- `KbForm`: the split state carries `dropped` and a `saved` count. Above the drafts, when
  `dropped.length > 0`, render `<p role="status">{DROPPED_LINES_NOTICE}</p>`, then
  `<p>{DROPPED_LINES_LIST_LABEL}</p>` and a `<ul>` with one `<li>` per dropped line. A draft's
  successful save increments `saved` (each draft can save once: its button is disabled after
  "Saved."); a new split resets it to 0. The delete offer shows only when
  `split.drafts.length > 0 && split.saved >= split.drafts.length` (plus the existing edit-page and
  whole-property conditions).
- `kb-warnings.ts`: new `wholePropertyCodesWarning(unitName: string): string` returning
  `` `This answer is shown to guests of every unit. Keep it on ${unitName} if the code is only for that unit.` ``.
  `AnswerForm` renders it as `<p role="status">` inside the FAQ fieldset when
  `unit !== null && scope === WHOLE_PROPERTY_SCOPE && !secret && looksLikeCodes(faqBody, [unit])`.
  When the box is ticked, only `TICKED_SHARED_NOTICE` shows (a ticked whole-property entry is never
  sent, so "shown to every unit" would be false).

## Steps to Reproduce

1. In `apps/web/src/lib/kb-warnings.unit.test.ts`, with units
   `[{ id: "g", name: "Garden" }, { id: "s", name: "Sea View" }]`, call
   `unitDraftBody("Garden key box:\n6047\n\nSea View key box:\n1234", seaView, units)`: it returns
   `"6047\n\nSea View key box:\n1234"` (contains Garden's 6047). The Garden draft contains 1234.
2. `unitDraftBody("## Garden\n\nKey box: 6047", garden, units)` and the same for Sea View: the Sea
   View draft is `""` but the Garden draft keeps `"Key box: 6047"` only by accident of having no
   heading, and the Sea View draft would hold it too if Sea View were named elsewhere.
3. `unitDraftBody("Sea View and Garden share the gate code 5555.\nGarden code 6047\nSea View code 1234", ...)`:
   the shared line is in no draft and nothing tells the host.
4. In `kb-form.dom.test.tsx`, render the edit form (`initialUpdatedAt` set) of a mixed entry with
   the split and delete actions, split, save only the first draft: "Delete original entry" appears
   although the second draft is unsaved.
5. In `answer-form.dom.test.tsx`, type "Key box code 6047", switch "Applies to" to "Whole property":
   no `role="status"` is shown.

## Root Cause Analysis

- `unitDraftBody` treats "a line naming no unit" as shared by default (kept when there is no
  heading) and decides headings by a heuristic (`named.length === 1 && !looksLikeCodes(line)`).
  A unit line with a code keyword ("Garden key box:") is never a heading, so its code on the next
  line has no heading and is copied to every draft; a blank line resets the heading, so a code in
  the next paragraph is also copied everywhere. The default "unowned means shared" is the wrong
  direction for secrets: an unowned code line must be dropped, not duplicated.
- Dropped content is computed implicitly (anything not pushed) and never returned, so the form
  has nothing to show.
- `KbForm` tracks a single `draftSaved` boolean set by the first successful save, not whether
  every draft is saved.
- `AnswerForm` only shows `TICKED_SHARED_NOTICE` (ticked and whole-property); the unticked
  whole-property case with code-like text has no branch at all.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md` - repository conventions (Yarn only, conventional commits, lefthook).
- `apps/web/AGENTS.md` - web rules: `@/` imports only, `*.dom.test.tsx` with
  `@testing-library/react`, `afterEach(cleanup)`, mocked `next/navigation`.
- `docs/conditional-docs.md` - index; the `packages/unit-names` entry applies ("When changing
  `kb-warnings.ts` ... name matching") and the `apps/web` host content and inbox entries.
- `apps/web/app_docs/host-content-edits.md` - documents `unitDraftBody`, the split drafts and
  `DELETE_ORIGINAL_NOTICE`; must be updated to the new rules.
- `apps/web/app_docs/host-inbox.md` - documents the FAQ scope and `faq_secret` box; add the new
  warning.
- `packages/unit-names/README.md` - name normalisation used by `namedUnits` (read only, unchanged).
- `apps/web/src/lib/kb-warnings.ts` - `unitDraftBody` (the leak), new `droppedLines`, new copy
  constants and `wholePropertyCodesWarning`, header comment.
- `apps/web/src/lib/kb-warnings.unit.test.ts` - unit tests for the split rules and dropped lines.
- `apps/web/src/app/dashboard/kb-form.tsx` - split state, dropped-lines notice and list, delete
  offer only after every draft saves.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx` - DOM tests for the notice, list and delete
  offer timing.
- `apps/web/src/app/dashboard/inbox/answer-form.tsx` - whole-property code warning.
- `apps/web/src/app/dashboard/inbox/answer-form.dom.test.tsx` - DOM test for that warning.
- `apps/web/src/lib/inbox-form.ts` - `WHOLE_PROPERTY_SCOPE` (`"property"`), read only.
- `specs/issue-167-adw-0869f9c7-sdlc_planner-scope-unit-secret-codes.md` - the plan that
  introduced the split drafts and delete offer, for context.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Write the failing unit tests in `apps/web/src/lib/kb-warnings.unit.test.ts`

- Add a `describe("unitDraftBody and droppedLines, no guessing (issue #175)")` with
  `const GARDEN = { id: "unit-garden", name: "Garden" }`, `const SEA = { id: "unit-sea", name: "Sea View" }`,
  `const GS = [GARDEN, SEA]`. Import `droppedLines` and `DROPPED_LINES_NOTICE` from `@/lib/kb-warnings`.
- `"Garden key box:\n6047\n\nSea View key box:\n1234"`: Garden draft is `"Garden key box:"`, Sea
  View draft is `"Sea View key box:"`; neither contains `6047` nor `1234`; `droppedLines` is
  `["6047", "1234"]`.
- The second leaking layout from the issue, with a blank line between heading and code:
  `"## Garden\n\nKey box: 6047\n\n## Sea View\n\nKey box: 1234"`: drafts `"## Garden"` and
  `"## Sea View"`; no draft contains a code; `droppedLines` is `["Key box: 6047", "Key box: 1234"]`.
- `"Garden code\n6047\nSea View code\n1234"`: drafts `"Garden code"` and `"Sea View code"`; dropped
  `["6047", "1234"]`.
- Shared line: `"Sea View and Garden share the gate code 5555.\nGarden code 6047\nSea View code 1234"`:
  Garden draft `"Garden code 6047"`, Sea View `"Sea View code 1234"`, dropped
  `["Sea View and Garden share the gate code 5555."]`.
- Non-code continuation stays: `"Garden key box 6047\nLeft of the front door\n\nSea View key box 1234"`:
  Garden draft `"Garden key box 6047\nLeft of the front door"`, Sea View `"Sea View key box 1234"`,
  dropped `[]`.
- A non-code line after a dropped code line is dropped too:
  `"Garden key box:\n6047\nLeft of the door\nSea View key box 1234"`: Garden draft
  `"Garden key box:"`, dropped `["6047", "Left of the door"]`.
- A leading line naming no unit is dropped, not shared: `"Wifi password: sunflower\nGarden code 6047\nSea View code 1234"`:
  drafts hold no `sunflower`; dropped `["Wifi password: sunflower"]`.
- Copy test: `DROPPED_LINES_NOTICE` equals "Some lines with codes did not name a unit and were not
  copied. Add them to the right unit's entry."
- Update the existing `describe("unitDraftBody")` cases to the new rules (they encode the old
  guessing):
  - "keeps lines naming no unit and drops other units' lines" becomes "drops lines naming no unit
    and other units' lines": both drafts lose `Wifi password: sunflower` (it is code-like and names
    no unit); `droppedLines` returns it.
  - "follows unit headings until a blank line": `"Apartment 1A\nKey box 5813\n\nApartment 1B\nKey box 6047"`
    now gives `"Apartment 1A"` and `"Apartment 1B"`, dropped `["Key box 5813", "Key box 6047"]`;
    rename to "never copies a code line that names no unit, even under a unit heading".
  - "keeps only the unit's sentences of a line naming both units" and "is empty when nothing names
    only the unit" stay as they are (add `droppedLines` = `["Apartment 1A and Apartment 1B share code 6047"]`
    to the latter).
- Add `describe("wholePropertyCodesWarning")`: `wholePropertyCodesWarning("Garden")` equals "This
  answer is shown to guests of every unit. Keep it on Garden if the code is only for that unit."
- Run `yarn turbo run test --filter=./apps/web` and confirm these new tests fail on the unfixed
  code (missing exports and the leak).

### 2. Fix `apps/web/src/lib/kb-warnings.ts`

- Add the constants `DROPPED_LINES_NOTICE` and `DROPPED_LINES_LIST_LABEL` (copy in Solution
  Statement) and `wholePropertyCodesWarning(unitName: string): string`.
- Add a private `assignParts<T>(body: string, units: T[]): { blank: boolean; parts: { owner: T | null; text: string }[] }[]`
  implementing the rules in Solution Statement (split on `/\r?\n/`; `previous: T | null`).
  Reuse `namedUnits`, `namesOnly` and `looksLikeCodes(line, units)`.
- Rewrite `unitDraftBody` on top of it: blank line -> push `""`; otherwise collect
  `parts.filter(p => p.owner?.id === unit.id).map(p => p.text)`, push `join(" ")` when non-empty
  and set `namesUnit` when any owned part names the unit (`namedUnits(text, units)` includes it).
  Return `""` when `!namesUnit`, else `kept.join("\n").replace(/\n{3,}/g, "\n\n").trim()`.
  Keep line text as is for whole lines (so headings like `## Garden` survive) and the trimmed
  sentence for sentence parts, as today.
- Add exported `droppedLines<T>(body, units): string[]` = every part with `owner === null` whose
  `text.trim()` is non-empty, trimmed, in order.
- Update the header comment: describe the new `unitDraftBody` rule (a line or sentence goes into a
  unit's draft only if it names that unit and no other; a line naming no unit only when it directly
  follows, in the same paragraph, a line kept for that unit and is not code-like; a code-like line
  naming no unit is never copied), `droppedLines`, the two new constants,
  `wholePropertyCodesWarning`, and that `DELETE_ORIGINAL_NOTICE` shows once every draft is saved.
  No em-dash.

### 3. Write the failing DOM tests in `apps/web/src/app/dashboard/kb-form.dom.test.tsx`

- Import `DROPPED_LINES_NOTICE` and `DROPPED_LINES_LIST_LABEL`.
- New `describe("KbForm dropped lines (issue #175)")`:
  - Render a new entry (`renderForm(LEAK, undefined, true)`) with
    `LEAK = { title: "Key boxes", body: "Apartment 1A key box:\n5813\n\nApartment 1B key box:\n6047\nApartment 1A and Apartment 1B share the gate code 5555.", applies_to: "", secret: "" }`;
    click "Split into unit entries". In the "New unit entries" region: a `role="status"` with
    `DROPPED_LINES_NOTICE` appears before the first draft form
    (`compareDocumentPosition` or index check), the list label text is shown, and the list items
    are `["5813", "6047", "Apartment 1A and Apartment 1B share the gate code 5555."]`; the
    Apartment 1A draft body is `"Apartment 1A key box:"` and contains neither `5813` nor `6047`.
  - With `MIXED` (every line owned), no `DROPPED_LINES_NOTICE` and no list.
- Change `describe("KbForm delete the original")`:
  - "offers to delete a saved original once a draft saves" becomes "offers to delete the original
    only once every draft is saved": mock two saved results (`savedDraft()` twice), save the first
    draft, assert no `DELETE_ORIGINAL_NOTICE` and no "Delete original entry" button; save the
    second draft, assert both appear.
  - "shows the notice without a button when there is no delete action": save both drafts before
    asserting.
  - "shows no notice on a new entry": save both drafts, still no notice.
  - Add: a failed save (splitAction resolving `{ status: "error", message: "x", round: prev.round + 1 }`)
    does not count: save draft 1 with an error and draft 2 successfully, no offer.
  - Add: re-clicking "Split into unit entries" after one save resets the count (save one draft,
    re-split, save one draft, no offer).
- Update the file's header comment for issue #175.
- Run the tests; confirm the new ones fail before step 4.

### 4. Fix `apps/web/src/app/dashboard/kb-form.tsx`

- Import `droppedLines`, `DROPPED_LINES_NOTICE`, `DROPPED_LINES_LIST_LABEL`.
- Replace `draftSaved` state with split state `{ round: number; drafts: SplitDraft[]; dropped: string[]; saved: number } | null`.
  `startSplit({ drafts, dropped })` sets `{ round: (current?.round ?? 0) + 1, drafts, dropped, saved: 0 }`.
- `saveDraft`: on `next.status === "saved"`, `setSplit((current) => current && { ...current, saved: current.saved + 1 })`.
- `offerDelete = split !== null && split.drafts.length > 0 && split.saved >= split.drafts.length && initialUpdatedAt !== undefined && (initial.applies_to ?? "") === ""`.
- In the split section, between the `<h2>` and the drafts, when `split.dropped.length > 0`, render
  `<p role="status">{DROPPED_LINES_NOTICE}</p>`, `<p>{DROPPED_LINES_LIST_LABEL}</p>` and
  `<ul>{split.dropped.map((line, index) => <li key={index}>{line}</li>)}</ul>`.
- `KbFields`'s `onSplit` prop becomes `(split: { drafts: SplitDraft[]; dropped: string[] }) => void`;
  the button passes `dropped: droppedLines(body, units)`.
- Update the comments on `deleteAction` ("offered once every split draft saves") and above
  `KbFields`.

### 5. Write the failing DOM test in `apps/web/src/app/dashboard/inbox/answer-form.dom.test.tsx`

- Import `wholePropertyCodesWarning`.
- New `describe("AnswerForm whole-property code warning (issue #175)")`:
  - Type "Key box code 6047", switch scope to `"property"`: a `role="status"` with
    `wholePropertyCodesWarning("Garden")` is shown; the box is unticked; the form still submits
    (`(await submit()).get("faq_scope")` is `"property"`).
  - Plain text ("Breakfast is at 8") on whole property: no warning.
  - Code text on the unit scope: no warning.
  - Code text, whole property, then tick the box: only `TICKED_SHARED_NOTICE` is shown.
  - `renderForm(null)` (no unit) with code text: no warning.
- The existing test "is unticked on a whole-property FAQ, and ticking it shows the never-sent
  notice" uses `screen.queryByText(TICKED_SHARED_NOTICE)` before ticking and a single
  `getByRole("status")` after, which still holds; keep it passing.
- Update the header comment.

### 6. Fix `apps/web/src/app/dashboard/inbox/answer-form.tsx`

- Import `wholePropertyCodesWarning`.
- Inside the FAQ fieldset, after the checkbox: when
  `unit && scope === WHOLE_PROPERTY_SCOPE && !secret && looksLikeCodes(faqBody, [unit])`, render
  `<p role="status">{wholePropertyCodesWarning(unit.name)}</p>`. Nothing blocks the submit.
- Extend the component comment with the warning (issue #175).

### 7. Update docs

- `apps/web/app_docs/host-content-edits.md`: rewrite the `unitDraftBody` bullet to the new rule;
  add `droppedLines`, `DROPPED_LINES_NOTICE` and the list above the drafts; change the
  `DELETE_ORIGINAL_NOTICE` bullet to "shown once every split draft has saved (a failed save does
  not count, a new split starts the count again)"; add an "Issue #175" testing bullet.
- `apps/web/app_docs/host-inbox.md`: add the whole-property code warning next to the `faq_secret`
  bullet.
- `docs/conditional-docs.md`: no new doc, so no new entry.
- Run `yarn check:em-dash`.

### 8. Browser coverage

- None added: the profile has no E2E suite and its Review section says every workspace, `apps/web`
  included, is reviewed from the diff, the plan and the test output. The DOM tests in steps 3 and
  5 render the real components in jsdom and cover each visible change (notice, list, delete offer
  timing, inbox warning).

### 9. Run the Validation Commands

- Run every command below; all must pass.

## Test Coverage

- `apps/web/src/lib/kb-warnings.unit.test.ts` (`*.unit.test.ts`, Vitest): the two leaking layouts
  from the issue, `## Garden` + blank line + `Key box: 6047`, `Garden code` + `6047`, the shared
  two-unit line, and `droppedLines`; catches any draft that copies a code-like line naming no unit
  (fails today: the Sea View draft holds 6047) and any silently dropped line.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx` (`*.dom.test.tsx`, jsdom): the dropped-lines
  notice and list above the drafts, and the delete offer only after every draft saved; fails today
  because the offer shows after the first save and no notice exists.
- `apps/web/src/app/dashboard/inbox/answer-form.dom.test.tsx` (`*.dom.test.tsx`, jsdom): the
  whole-property code warning; fails today because nothing is shown.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/web` - before the fix (after steps 1, 3, 5) the new tests
  fail (reproduces the leak, the early delete offer and the missing warning); after the fix all
  pass.
- `yarn turbo run typecheck --filter=./apps/web` - the changed `onSplit` and split state types.
- `yarn turbo run lint --filter=./apps/web` - `@/` imports and lint rules.
- `yarn prettier --check .` - formatting.
- `yarn knip` - every new export (`droppedLines`, `DROPPED_LINES_NOTICE`,
  `DROPPED_LINES_LIST_LABEL`, `wholePropertyCodesWarning`) is used.
- `yarn check:em-dash` - no em-dash in any tracked file, this spec included.
- `yarn turbo run build --filter=./apps/web` - the app still builds.

No database command: nothing under `supabase/` changes and no migration is needed.

## Notes

- No new dependency, no migration, no change to the agent: the agent never parses unit names out of
  an entry; this fix only changes what the host's split drafts start with and what the forms show.
- Behaviour change on purpose: a line naming no unit is no longer copied into every draft as
  "shared" (e.g. a leading `Wifi password: ...` line). It is listed as not copied so the host keeps
  it in the original whole-property entry. This is the issue's "stop guessing when the layout is
  unclear".
- "Directly follows" is read as: in the same paragraph, right after a line kept for that unit, or
  after further non-code lines kept for it; a dropped line or a blank line ends the run.
- The delete offer uses a saved count rather than per-unit ids: each draft's button is disabled
  after "Saved.", so each draft adds at most one; failed saves do not count.
- No paid eval runs (`yarn workspace guest-communication-agent eval` is never run). The eval
  baseline is regenerated in #145.
- No em-dash anywhere; to search for one use `yarn check:em-dash`.
