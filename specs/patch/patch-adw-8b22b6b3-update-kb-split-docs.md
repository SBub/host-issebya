# Patch: Update the web feature docs for the issue #175 KB split and inbox warning

## Metadata

adw_id: `8b22b6b3`
review_change_request: `Issue #1: Spec step 7 (Update docs) is not implemented. apps/web/app_docs/host-content-edits.md still describes the old unitDraftBody heading and shared-line rules, says DELETE_ORIGINAL_NOTICE is shown after a split draft saves, and has no droppedLines, DROPPED_LINES_NOTICE, dropped-lines list or Issue #175 testing bullet. apps/web/app_docs/host-inbox.md does not mention wholePropertyCodesWarning. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-175-adw-8b22b6b3-sdlc_planner-kb-split-never-copy-unnamed-codes.md`
**Issue:** Step 7 of the spec (Update docs) was skipped. The branch changes no file under
`apps/web/app_docs/`, so `host-content-edits.md` still documents the guessing rules the fix removes
(a unit line as a heading for the lines under it; unnamed "shared" lines kept when there is no
heading) and the old delete-offer timing, and `host-inbox.md` does not document the new
whole-property code warning. The docs contradict the shipped behaviour.
**Solution:** Docs-only edit of the two feature docs to match the code already on the branch
(`apps/web/src/lib/kb-warnings.ts`, `apps/web/src/app/dashboard/kb-form.tsx`,
`apps/web/src/app/dashboard/inbox/answer-form.tsx`). No code, test or index change
(`docs/conditional-docs.md` needs no new entry: no new doc).

## Files to Modify

- `apps/web/app_docs/host-content-edits.md`
- `apps/web/app_docs/host-inbox.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rewrite the `unitDraftBody` bullet and add the dropped-lines bullet in `host-content-edits.md`

- Replace the whole `unitDraftBody(body, unit, units)` bullet (currently around lines 101-107) with
  the new rule: it splits the body on newlines; a line (or, for a line naming several units, a
  sentence) goes into a unit's draft only if it names that unit and no other. A line naming no unit
  goes in only when it directly follows, in the same paragraph, a line kept for that unit and does
  not look like codes (`looksLikeCodes`). A code-like line naming no unit is never copied into any
  draft, and a blank line or a dropped line ends the run. The draft is empty when nothing kept
  names this unit, so a draft never starts with another unit's code. Remove every mention of
  "heading" and "shared lines".
- Directly after it, add a bullet for `droppedLines(body, units)`: every line or sentence the split
  copies into no draft. When it is not empty, the "New unit entries" section shows, above the
  drafts, `DROPPED_LINES_NOTICE` ("Some lines with codes did not name a unit and were not copied.
  Add them to the right unit's entry.") as `<p role="status">`, then `DROPPED_LINES_LIST_LABEL`
  ("Not copied into any unit entry. Keep shared lines in the original whole-property entry,
  unticked:") and the list of those lines. Copy the two strings verbatim from
  `apps/web/src/lib/kb-warnings.ts` lines 42-46.

### Step 2: Fix the `DELETE_ORIGINAL_NOTICE` bullet and add the Issue #175 testing bullet in `host-content-edits.md`

- In the `DELETE_ORIGINAL_NOTICE` bullet (around lines 112-113), replace "shown after a split draft
  saves" with "shown once every split draft has saved (a failed save does not count, a new split
  starts the count again)". Keep the rest (edit page only, owner-only "Delete original entry"
  button).
- In the testing section, right after the `Issue #149` bullet (around line 195), add an
  `Issue #175` bullet: `kb-warnings.unit.test.ts` covers the two leaking layouts (`## Garden` +
  blank line + `Key box: 6047`, and `Garden code` + `6047`), the shared two-unit line, unnamed
  follow-on lines and `droppedLines`; `kb-form.dom.test.tsx` covers the dropped-lines notice and
  list above the drafts and the delete offer shown only after every draft saved;
  `src/app/dashboard/inbox/answer-form.dom.test.tsx` covers the whole-property code warning (see
  `host-inbox.md`).

### Step 3: Document the whole-property code warning in `host-inbox.md`

- In "FAQ prefill and kb/changed", right after the `faq_secret` bullet (around lines 95-100), add a
  bullet: when the conversation has a unit, the FAQ answer looks like codes (`looksLikeCodes`), the
  scope is Whole property and the box is not ticked, the form shows
  `wholePropertyCodesWarning(unit.name)` as `<p role="status">`: "This answer is shown to guests of
  every unit. Keep it on <unit> if the code is only for that unit." It is a warning only and does
  not block the send; ticking the box replaces it with `TICKED_SHARED_NOTICE`.
- If `host-inbox.md` has a tests section (`## Tests`, line 112), add one line there:
  `answer-form.dom.test.tsx` covers the warning (code answer on the whole property, none for plain
  text, the unit scope, a ticked box or a conversation without a unit) (issue #175).

### Step 4: Check format and characters

- Write no em-dash character anywhere; use commas, colons or parentheses.
- Run `yarn prettier --write apps/web/app_docs/host-content-edits.md apps/web/app_docs/host-inbox.md`
  if the check below reports them.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn check:em-dash` - no em-dash in any tracked file, the two docs and this patch plan included.
- `yarn prettier --check .` - formatting of the edited Markdown.
- `git diff --stat origin/develop...HEAD -- apps/web/app_docs/` - both docs now appear in the
  branch diff.
- `yarn turbo run test --filter=./apps/web` - unchanged code still passes (docs-only patch, no
  regression expected).

## Patch Scope

**Lines of code to change:** about 35 lines of Markdown across two docs, no code
**Risk level:** low
**Testing required:** em-dash and Prettier checks; web unit and DOM tests as a regression guard
