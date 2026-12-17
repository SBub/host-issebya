# Bug: KB split helper: confirm before deleting the only copy of a code, no resurrected drafts, Wi-Fi words count as codes

## Metadata

issue_number: `185`
adw_id: `bd287073`
issue_json: `{"number":185,"title":"KB split helper: confirm before deleting the only copy of a code, no resurrected drafts, Wi-Fi words count as codes"}`

## Bug Description

Follow-ups from the code review of PR #184 (issue #180) on the "Split into unit entries" helper of the knowledge base form in `apps/web`. No code leaks any more; the remaining risk is losing a code.

1. **Delete original removes the only copy of a code.** Since #180 codes are never prefilled into the drafts. A host can save a draft containing only "Sea View Apartment:" (no code) and discard another. The form then offers **Delete original entry**, which deletes the stored whole-property entry, the only place that unit's code still lives. Expected: before deleting, the form lists each code-like line of the original that appears (normalized) in no saved unit entry from this split and asks "These lines are in no unit entry yet: <list>. Delete the original anyway?" with **Delete anyway** and **Cancel**. When every code-like line is in a saved entry, it deletes directly as today.
2. **A second Split click resurrects saved drafts.** `startSplit` resets `saved: []`; the **Split into unit entries** button is still shown while a split is open, so clicking it again shows the already-saved drafts as unsaved, and saving them again creates duplicate entries. Expected: the button is hidden while a split with drafts is open.
3. **Secrets without digits or code keywords are copied.** "Garden Apartment Wi-Fi: GardenNet, sunflower. Sea View Wi-Fi: SeaNet, moonlight." is not code-like for `looksLikeCodes` (no 3+ digit run, no keyword), so the line, which contains only one full unit name ("Garden Apartment"), is copied whole into the Garden draft, Sea View's Wi-Fi password included. Expected: Wi-Fi and network words count as code words, so the line is copied into no draft and listed under the dropped-lines notice.

## Problem Statement

- `KbForm` (`apps/web/src/app/dashboard/kb-form.tsx`) tracks only the unit ids of saved drafts, not what they contain, so it cannot tell whether the original's codes were moved anywhere before offering to delete it, and the delete is a single unguarded submit.
- `KbFields` renders the Split button whenever `onSplit` is set, regardless of an open split, and `startSplit` throws away the saved state.
- `CODE_KEYWORDS` in `apps/web/src/lib/kb-warnings.ts` lacks "wi-fi", "wifi", "network" and "rede" ("password" and "senha" are already there).

## Solution Statement

- `kb-warnings.ts`:
  - Add `"wi-fi"`, `"wifi"`, `"network"`, `"rede"` to `CODE_KEYWORDS` (keep the existing `"password"`, `"senha"`; do not duplicate). `hasWholeWord` already handles the hyphen (`-` is not a word char), so "wi-fi" matches "Wi-Fi:" after `normalize`.
  - Add `codeLines(body, units): string[]`: every part from `assignParts` (line, or sentence of a line naming two or more full unit names) whose text `looksLikeCodes`, trimmed, empty ones skipped. Same splitting as `droppedLines`, so the list the host sees matches the drafts.
  - Add `linesMissingFrom(lines: string[], bodies: string[]): string[]`: the lines whose normalized form (`normalize`, whitespace runs collapsed to one space, trimmed) is a substring of no normalized body; deduplicated, order kept.
  - Add copy constants `UNSAVED_CODES_NOTICE = "These lines are in no unit entry yet:"` and `DELETE_ANYWAY_QUESTION = "Delete the original anyway?"`.
  - Update the header comment (list `codeLines`, `linesMissingFrom`, the confirm, the new keywords).
- `kb-form.tsx`:
  - Split state gains `codes: string[]` (from `codeLines(body, units)` at split time, computed in `KbFields`'s onClick and passed in `SplitResult`) and `savedBodies: string[]`. `saveDraftFor` appends `String(formData.get("body") ?? "")` to `savedBodies` when the save returns `status === "saved"` (same place `saved` is updated).
  - `missing = linesMissingFrom([...split.codes, ...codeLines(initial.body ?? "", units)], split.savedBodies)` when `offerDelete`. Including `initial.body` (the stored entry that the delete removes) covers a host who edited the textarea before splitting.
  - A `confirmDelete` boolean state. When `offerDelete && deleteAction`:
    - `missing.length === 0`: today's `<form action={deleteAction}><button type="submit">Delete original entry</button></form>`.
    - otherwise, while not confirming: `<button type="button">Delete original entry</button>` that sets `confirmDelete` true. While confirming: `<p role="status">{UNSAVED_CODES_NOTICE}</p>`, a `<ul>` of the missing lines, `<p>{DELETE_ANYWAY_QUESTION}</p>`, then `<form action={deleteAction}><button type="submit">Delete anyway</button></form>` and `<button type="button">Cancel</button>` (sets it back to false).
    - Keep `DELETE_ORIGINAL_NOTICE` shown exactly as today.
  - Pass `onSplit={splitAction && (split === null || split.drafts.length === 0) ? startSplit : undefined}`, so the Split button is hidden while a split has drafts on screen (saved or unsaved). When every draft was discarded (nothing saved, since only unsaved drafts can be discarded) the host may split again. `startSplit` keeps its reset: it can now only run when nothing is saved.
  - Update the comment above `KbFields` and the `offerDelete` comment.

Keep the strings "Delete the original whole-property entry so its codes are not kept twice.", "Delete original entry", "Discard this draft" and the `DROPPED_LINES_NOTICE` text unchanged.

## Steps to Reproduce

DOM (jsdom, `renderForm` in `kb-form.dom.test.tsx`), with units "Apartment 1A"/"Apartment 1B" and the stored whole-property `MIXED` entry ("Apartment 1A: code 5813. Apartment 1B: code 6047."), split and delete actions:

1. Click **Split into unit entries**; submit both drafts (bodies empty: codes are never copied) with a saving `splitAction`.
2. **Delete original entry** appears and is a submit button of a form whose action is `deleteAction`: one click deletes the only copy of both codes. (Bug 1.)
3. Fresh render; split; save draft 0; the Split button is still there; click it: draft 0 shows **Discard this draft** again and can be saved a second time. (Bug 2; the current test "starts the count again on a new split" encodes this behaviour.)
4. Unit: `unitDraftBody("Garden Apartment Wi-Fi: GardenNet, sunflower. Sea View Wi-Fi: SeaNet, moonlight.", garden, units)` with units "Garden Apartment" and "Sea View Apartment" returns the whole line, `SeaNet, moonlight` included. (Bug 3.)

## Root Cause Analysis

- Bug 1: `offerDelete` (`kb-form.tsx:108-113`) depends only on counts (`saved.length > 0`, `unsaved === 0`). Since #180 a saved draft no longer implies the codes were moved (drafts start without codes), and a discarded draft drops a unit entirely, so the counts say nothing about whether the codes survive elsewhere. The form never records saved draft bodies and never compares them with the original's code lines.
- Bug 2: `KbFields` renders the Split button whenever `onSplit` is given (`kb-form.tsx:266`), and `startSplit` (`kb-form.tsx:67-69`) rebuilds state with `saved: []` and a new `round` (new draft form keys), so saved drafts remount as fresh unsaved forms.
- Bug 3: `looksLikeCodes` (`kb-warnings.ts:52-81`) recognizes only digit runs and `CODE_KEYWORDS`, none of which covers a named Wi-Fi network and its password. The line holds one full unit name, so `ownerOf` assigns it to Garden Apartment and `unitDraftBody` copies it.

## Relevant Files

Use these files to fix the bug:

- `apps/web/src/lib/kb-warnings.ts` - `CODE_KEYWORDS`, `looksLikeCodes`, `assignParts`, `droppedLines`; gets the new keywords, `codeLines`, `linesMissingFrom` and the two copy constants.
- `apps/web/src/lib/kb-warnings.unit.test.ts` - unit tests for the keywords, `codeLines` and `linesMissingFrom`.
- `apps/web/src/app/dashboard/kb-form.tsx` - `KbForm` split state, `saveDraftFor`, `offerDelete`, the delete offer and the Split button.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx` - DOM tests of the split and delete flow ("KbForm delete the original"); the test "starts the count again on a new split" is replaced.
- `apps/web/app_docs/host-content-edits.md` - feature doc for the split helper (the `DELETE_ORIGINAL_NOTICE` and split bullets, the test list); conditional-docs points here for split changes.
- `apps/web/AGENTS.md` - DOM test rules (`*.dom.test.tsx`, `afterEach(cleanup)`, mock `next/navigation`, `@/` imports).
- `docs/conditional-docs.md` - index; the existing `host-content-edits.md` entry already covers this ("When changing how a whole-property KB entry is split into unit drafts"); no new entry needed.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Code words (bug 3) in `kb-warnings.ts`

- Add `"wi-fi"`, `"wifi"`, `"network"`, `"rede"` to `CODE_KEYWORDS`; leave the existing entries.
- Update the `looksLikeCodes` line of the header comment to mention the Wi-Fi and network words.

### 2. Code-line helpers in `kb-warnings.ts`

- Add and export `codeLines(body, units)` (parts from `assignParts` whose text `looksLikeCodes`, trimmed, non-empty).
- Add and export `linesMissingFrom(lines, bodies)` with a small private `comparable(text)` (`normalize(text).replace(/\s+/g, " ").trim()`): returns the deduplicated lines whose comparable form is in no comparable body.
- Add and export `UNSAVED_CODES_NOTICE` and `DELETE_ANYWAY_QUESTION` (texts above).
- Document both helpers and the confirm in the header comment.

### 3. Unit tests in `kb-warnings.unit.test.ts`

- `looksLikeCodes`: true for "Sea View Wi-Fi: SeaNet, moonlight.", "Wifi: GardenNet", "Network: GardenNet", "Rede: CasaNet"; still false for "Bins are in the courtyard.".
- New `describe("Wi-Fi words count as codes (issue #185)")` with units `{ id: "garden", name: "Garden Apartment" }`, `{ id: "sea", name: "Sea View Apartment" }` and the issue's body: `unitDraftBody` is `""` for both units (no "GardenNet", no "SeaNet", no "moonlight"), and `droppedLines` lists the line.
- `codeLines`: for `"Apartment 1A: code 5813. Apartment 1B: code 6047.\nBins are in the courtyard."` returns the two code sentences only.
- `linesMissingFrom`: a line found in a body with different case, diacritics and spacing is not missing; a line in no body is; duplicates are listed once; empty bodies list every line.

### 4. Confirm before deleting (bug 1) in `kb-form.tsx`

- Extend `SplitResult` with `codes: string[]`; the Split onClick in `KbFields` passes `codes: codeLines(body, units)`.
- Extend the split state with `savedBodies: string[]` (initialised `[]` in `startSplit`); in `saveDraftFor`, on `status === "saved"`, append `String(formData.get("body") ?? "")`.
- Add `const [confirmDelete, setConfirmDelete] = useState(false);` and compute `missing` as in the Solution Statement (only when `offerDelete`).
- Render the delete offer as described: direct submit form when nothing is missing; otherwise a `type="button"` **Delete original entry** that opens the confirm with the notice, the list, the question, **Delete anyway** (submit in a `<form action={deleteAction}>`) and **Cancel** (`type="button"`, closes the confirm). Hide **Delete original entry** while the confirm is open.
- Keep `DELETE_ORIGINAL_NOTICE` and the no-`deleteAction` case (notice only, no buttons) unchanged.

### 5. No resurrected drafts (bug 2) in `kb-form.tsx`

- Pass `onSplit` only when `splitAction && (split === null || split.drafts.length === 0)`.
- Update the comments (`saved`, `offerDelete`, the `KbFields` comment block) to describe the hidden button and the confirm.

### 6. DOM tests in `kb-form.dom.test.tsx`

- Import `UNSAVED_CODES_NOTICE` and `DELETE_ANYWAY_QUESTION`. Extend the file's header comment with issue #185.
- Add a helper in "KbForm delete the original" to type into a draft's body (`fireEvent.change` on the textarea named `body` inside `section.querySelectorAll("form")[index]`) before saving it.
- New tests:
  - "asks before deleting when a code line is in no saved entry": split `MIXED`, save both drafts empty; clicking **Delete original entry** does not call `deleteAction`, shows `UNSAVED_CODES_NOTICE`, both code sentences ("Apartment 1A: code 5813.", "Apartment 1B: code 6047.") as list items, `DELETE_ANYWAY_QUESTION`, **Delete anyway** and **Cancel**; **Cancel** hides the confirm and shows **Delete original entry** again, `deleteAction` not called; open again and submit **Delete anyway**: `deleteAction` called once.
  - "lists only the code lines missing from saved entries": type "Apartment 1A: code 5813." (different case or spacing allowed) into draft 0, save both; the confirm lists only the 1B sentence.
  - "deletes directly when every code line is in a saved entry": type each unit's code sentence into its draft, save both; submitting the form of **Delete original entry** calls `deleteAction` with no confirm shown (`UNSAVED_CODES_NOTICE` absent).
  - "counts a discarded draft's code as missing": save draft 0 with its sentence, discard draft 1; the confirm lists the 1B sentence.
  - "hides Split into unit entries while a split is open" (replaces "starts the count again on a new split"): split, the button is gone; save draft 0; still gone; draft 0 still shows no **Discard this draft**; after discarding every draft of a fresh split the button is back.
- Keep the existing delete-offer tests passing (they only check the notice and the button presence).

### 7. Feature doc

- In `apps/web/app_docs/host-content-edits.md`: add `specs/issue-185-adw-bd287073-sdlc_planner-kb-split-keep-codes-safe.md` to the spec list; in the split bullets say the Split button is hidden while a split has drafts open; in the `DELETE_ORIGINAL_NOTICE` bullet describe the confirm (`codeLines`, `linesMissingFrom`, **Delete anyway**, **Cancel**, direct delete when nothing is missing); note the new code words under `looksLikeCodes`; add an issue #185 line to the tests section.

### 8. Browser review

- E2E is `none` and `web` is not started by ADW: per the profile's Review section, the reviewer checks this from the diff, the plan and the DOM test output. No screenshots and no `e2e/*.md` journey: the DOM tests drive the exact click flow deterministically.

### 9. Validate

- Run every command in `Validation Commands`. Confirm no em-dash with `yarn check:em-dash`.

## Test Coverage

- `apps/web/src/lib/kb-warnings.unit.test.ts` (Vitest unit): the Wi-Fi sentence case fails today (the line is copied into the Garden draft) and passes once the code words are added; `codeLines`/`linesMissingFrom` pin the comparison.
- `apps/web/src/app/dashboard/kb-form.dom.test.tsx` (Vitest jsdom): "asks before deleting when a code line is in no saved entry" fails today (one click submits `deleteAction`); "hides Split into unit entries while a split is open" fails today (the button stays and resurrects saved drafts).

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn workspace web vitest run src/lib/kb-warnings.unit.test.ts src/app/dashboard/kb-form.dom.test.tsx` - reproduce: run the new tests before the fix (they fail) and after (they pass).
- `yarn turbo run typecheck --filter=./apps/web` - types of the new split state and helpers.
- `yarn turbo run lint --filter=./apps/web` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting.
- `yarn knip` - the new exports are all used.
- `yarn check:em-dash` - no em-dash in any tracked file, this plan included.
- `yarn turbo run test --filter=./apps/web` - all web unit and DOM tests.
- `yarn turbo run build --filter=./apps/web` - the app builds.

## Notes

- No new dependency. No database change, so no Supabase commands are needed.
- `"password"` and `"senha"` were already in `CODE_KEYWORDS`; only "wi-fi", "wifi", "network" and "rede" are new. "network" and "rede" may also tick the box for harmless text ("the network is slow"); erring toward a code is the safe side here and the host can untick.
- The comparison is a normalized substring match of each code line or sentence. A host who saves only "code 5813" (without "Apartment 1A:") still gets the confirm; that is a false prompt, never a lost code, and **Delete anyway** is one click.
- The guest-communication-agent's own other-unit secret check is out of scope for this issue.
- No paid eval runs.
