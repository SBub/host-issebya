# Patch: Update the KB split feature doc for issue #180

## Metadata

adw_id: `5da71b43`
review_change_request: `Issue #1: Spec step 6 (update apps/web/app_docs/host-content-edits.md) is missing from the diff. The doc still describes the old unitDraftBody rule (unit lines and non-code continuation lines copied), quotes the old DROPPED_LINES_NOTICE and the removed DROPPED_LINES_LIST_LABEL, and says the delete offer shows once every split draft has saved, with no Discard this draft and no Delete entry inside KbForm. Fix on this branch as spec step 6 says, check the test-coverage description near line 211, then run yarn prettier --check . and yarn check:em-dash. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-180-adw-5da71b43-sdlc_planner-kb-split-never-prefill-codes.md`
**Issue:** `apps/web/app_docs/host-content-edits.md` was not touched by this branch, so it
contradicts the shipped code in `apps/web/src/lib/kb-warnings.ts` and
`apps/web/src/app/dashboard/kb-form.tsx`: lines 102-108 (old `unitDraftBody` rule with
continuation lines), lines 109-113 (old `DROPPED_LINES_NOTICE` text and the removed
`DROPPED_LINES_LIST_LABEL`), lines 118-123 (delete offer after every draft saved, delete button
only in the edit page) and the issue #175 test-coverage bullet at lines 209-214 (follow-on lines,
"every draft saved").
**Solution:** Docs-only edit of that one file, following spec step 6: rewrite the three bullets
to match the code, correct the #175 coverage bullet and add an issue #180 coverage bullet. No code
or test change.

## Files to Modify

- `apps/web/app_docs/host-content-edits.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rewrite the `unitDraftBody` bullet (lines 102-108)

- Replace it with: `unitDraftBody(body, unit, units)` in `src/lib/kb-warnings.ts` splits the body
  on newlines. A code-like line or sentence (`looksLikeCodes`) is never copied into any draft,
  whatever unit it names. A non-code line goes into a unit's draft only if it contains that unit's
  full normalized name and no other unit's full name; for a line containing several full unit
  names, each sentence is judged this way. A distinctive word of a unit name alone never counts,
  and lines following a kept line (continuation lines) are no longer copied. A draft therefore
  opens with only the unit's non-code lines, often empty, and never with a code: the host adds
  each code from the dropped-lines list.
- Also adjust line 98-101 wording only if it says the draft body is "prefilled" with codes (it
  says "the body from `unitDraftBody(...)`", which stays correct; leave it).

### Step 2: Rewrite the `droppedLines` bullet (lines 109-113)

- Replace it with: `droppedLines(body, units)`: every line or sentence the split copies into no
  draft (every code-like line, and every non-code line not tied to exactly one unit's full name).
  When it is not empty, the "New unit entries" section shows, above the drafts,
  `DROPPED_LINES_NOTICE` ("These lines were not copied. Codes are never copied automatically: add
  each code to its unit's entry yourself. Keep shared lines in the original whole-property entry,
  unticked:") as `<p role="status">`, followed directly by the list of those lines.
- Copy the notice text verbatim from `apps/web/src/lib/kb-warnings.ts:42-43`. Remove every
  mention of `DROPPED_LINES_LIST_LABEL` from the file (verify with a search of the file only).

### Step 3: Rewrite the `DELETE_ORIGINAL_NOTICE` bullet (lines 118-123)

- Replace it with: `DELETE_ORIGINAL_NOTICE` ("Delete the original whole-property entry so its
  codes are not kept twice."): shown once at least one split draft is saved and no unsaved draft
  is left (a failed save does not count; discarding every draft without saving any shows no
  offer; a new split starts again), only when editing a stored whole-property entry. Each unsaved
  draft has a **Discard this draft** button that drops it from the screen (nothing stored is
  deleted), so an unneeded empty draft does not block the offer. The "Delete original entry"
  button shows with the notice only when `KbForm` gets a `deleteAction`. `KbForm` also renders the
  edit page's **Delete entry** button from `deleteAction`, hidden while unsaved drafts are open and
  while the delete offer shows; `src/app/dashboard/kb/[kbId]/page.tsx` passes `deleteKbAction`
  bound to the entry, for owners only (owner only under RLS), and no longer renders its own delete
  form. The new-entry page passes no `deleteAction`.
- Check each claim against `apps/web/src/app/dashboard/kb-form.tsx` (`offerDelete`,
  `discardDraft`, the final `deleteAction` form) and `apps/web/src/app/dashboard/kb/[kbId]/page.tsx`
  before saving; keep only what the code does.

### Step 4: Fix the test-coverage bullets (lines 209-214)

- In the issue #175 bullet, replace "unnamed follow-on lines" with "unnamed follow-on lines (now
  dropped)" and "the delete offer shown only after every draft saved" with "the delete offer
  shown only once no unsaved draft is left", so it no longer states the old behaviour.
- Add after it an issue #180 bullet: `kb-warnings.unit.test.ts` ("codes never prefilled (issue
  #180)") covers that no code line reaches any draft (a unit named by one word, a unit's full
  name, the line under a unit line, a code after a heading and blank line), full names only, and
  no continuation lines; `kb-form.dom.test.tsx` covers drafts opened with no code, Delete entry
  hidden while drafts are unsaved, Discard this draft per unsaved draft, the delete offer after
  saving and discarding, no offer when every draft is discarded, and no Delete entry without a
  delete action or on a new entry.

### Step 5: Format and check

- Run `yarn prettier --write apps/web/app_docs/host-content-edits.md` if the check fails, then
  the validation below. Write no em-dash.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `git diff --stat origin/develop` - `apps/web/app_docs/host-content-edits.md` now appears.
- `grep -n "DROPPED_LINES_LIST_LABEL\|every split draft has saved" apps/web/app_docs/host-content-edits.md` - no output.
- `yarn prettier --check .` - formatting.
- `yarn check:em-dash` - no em-dash in any tracked file.
- `yarn turbo run test --filter=./apps/web` - unchanged code, still green (docs-only patch).

## Patch Scope

**Lines of code to change:** about 35 lines of Markdown, no code
**Risk level:** low
**Testing required:** prettier and em-dash checks; web tests re-run only to confirm no regression
