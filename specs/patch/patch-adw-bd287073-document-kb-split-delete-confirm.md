# Patch: Document the KB split delete confirm, hidden Split button and Wi-Fi code words

## Metadata

adw_id: `bd287073`
review_change_request: `Issue #1: Spec step 7 (Feature doc) is not in the diff. apps/web/app_docs/host-content-edits.md is unchanged compared with origin/develop. Edit it as spec step 7 lists: spec path in the spec list, Split button hidden while a split has drafts on screen, the delete confirm in the DELETE_ORIGINAL_NOTICE bullet, the new code words under looksLikeCodes, and an issue #185 line in the tests section. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-185-adw-bd287073-sdlc_planner-kb-split-keep-codes-safe.md`
**Issue:** Spec step 7 (Feature doc) was never done. `apps/web/app_docs/host-content-edits.md` does not list the issue #185 spec, still says clicking Split again replaces the drafts (the button is now hidden while a split has drafts on screen), does not describe the delete confirm (`codeLines`, `linesMissingFrom`, `UNSAVED_CODES_NOTICE`, `DELETE_ANYWAY_QUESTION`, **Delete anyway**, **Cancel**), does not list the new code words, and has no issue #185 testing line.
**Solution:** Documentation-only edit of that one file, describing the behaviour already implemented in `apps/web/src/lib/kb-warnings.ts` and `apps/web/src/app/dashboard/kb-form.tsx` on this branch. No code changes.

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/host-content-edits.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Spec list and looksLikeCodes words

- In the `**Specifications:**` list (lines 5 to 13), append after the issue-180 entry:
  `- specs/issue-185-adw-bd287073-sdlc_planner-kb-split-keep-codes-safe.md`
- In the mixed entry warning bullet describing `looksLikeCodes(body, units)` (around line 59), extend the keyword list so it reads: one of the whole words `code`, `password`, `passcode`, `pin`, `key box`, `keybox`, `senha`, `codigo` (so `código` too), and since issue #185 the Wi-Fi and network words `wi-fi`, `wifi`, `network`, `rede`, so a Wi-Fi line such as "Sea View Wi-Fi: SeaNet, moonlight." counts as a code and is never copied into a split draft.

### Step 2: Split bullet (around line 98)

- Replace the sentence "Clicking the button again replaces the drafts." with: the button is hidden while a split has drafts on screen, saved or not (`KbForm` passes no `onSplit` then), so a second click can never show saved drafts as unsaved again; it comes back once every draft is discarded, and a new split starts the count again (issue #185). Keep "The host can still edit each draft before saving."

### Step 3: DELETE_ORIGINAL_NOTICE bullet (around line 121)

- After the sentence "The "Delete original entry" button shows with the notice only when `KbForm` gets a `deleteAction`.", add the confirm (issue #185): `KbForm` collects the original's code lines with `codeLines` (exported from `src/lib/kb-warnings.ts`, every code-like line or sentence, split like `droppedLines`), both from the body at split time and from the stored body, and keeps each saved draft's submitted body. `linesMissingFrom(lines, bodies)` returns the lines found in no saved draft body (case, diacritics and spacing ignored, each line once). When that list is empty, **Delete original entry** submits `deleteAction` directly. Otherwise the click shows `UNSAVED_CODES_NOTICE` ("These lines are in no unit entry yet:") as `<p role="status">`, the list of missing lines, `DELETE_ANYWAY_QUESTION` ("Delete the original anyway?"), a **Delete anyway** button that submits `deleteAction`, and a **Cancel** button that hides the confirm. A discarded draft's code counts as missing, so the only copy of a code is never deleted in one click.

### Step 4: Testing section line (after the issue #180 bullet, around line 229)

- Add a bullet: `- Issue #185: kb-warnings.unit.test.ts covers the Wi-Fi and network words in looksLikeCodes ("counts Wi-Fi and network words as code words (issue #185)"), a Wi-Fi sentence copied into no draft and listed as dropped ("Wi-Fi words count as codes (issue #185)"), codeLines and linesMissingFrom (case, diacritics and spacing ignored, each missing line once); kb-form.dom.test.tsx ("KbForm delete the original") covers the confirm when a code line is in no saved entry, only the missing code lines listed, the direct delete when every code line is saved, a discarded draft's code counted as missing, and Split into unit entries hidden while a split is open.` (format identifiers in backticks as the neighbouring bullets do).
- Plain hyphens only, no em-dash. Wrap lines at about 100 characters like the rest of the file; prettier decides the final layout.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` (if it fails on this file, run `yarn prettier --write apps/web/app_docs/host-content-edits.md` and re-check)
- `yarn check:em-dash`
- `git diff --stat origin/develop -- apps/web/app_docs/host-content-edits.md` shows the file changed
- `yarn knip`

## Patch Scope

**Lines of code to change:** about 25 lines of Markdown, no code
**Risk level:** low
**Testing required:** formatting and em-dash checks only; the behaviour described is already covered by the branch's unit and DOM tests
