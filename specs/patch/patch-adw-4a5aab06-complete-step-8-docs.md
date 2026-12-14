# Patch: Complete spec step 8 documentation for reload after save conflict

## Metadata

adw_id: `4a5aab06`
review_change_request: `Issue #1: Spec step 8 (Documentation) was not done: apps/web/app_docs/host-content-edits.md is not in the branch diff. The doc lacks the four required notes: (1) Reload calls router.refresh() and the form switches to the server's values and version once that version is newer (formView in form-state.ts); (2) a missing or blank loaded_updated_at returns "This form is out of date. Reload and try again." without a database call; (3) under Testing, the integration tests delete the properties they create; (4) How to Use step 3 should read "On a conflict, click Reload: the form shows the latest saved version; reapply the change and save." Severity: blocker`

## Issue Summary

**Original Spec:** specs/issue-29-adw-4a5aab06-sdlc_planner-fix-reload-after-save-conflict.md
**Issue:** Step 8 of the spec (Documentation) was skipped: `apps/web/app_docs/host-content-edits.md` is unchanged on this branch and does not describe the new Reload behaviour, the stale form guard, the integration test cleanup, or the new How to Use wording.
**Solution:** Edit only `apps/web/app_docs/host-content-edits.md`: add two bullets under "How it works", one note under "Testing", and replace How to Use step 3 with the exact sentence from the spec. No `docs/conditional-docs.md` change, no em-dashes.

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/host-content-edits.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the two "How it works" notes

- Directly after the existing "Optimistic locking: ..." bullet, add a bullet:
  `- Reload: the conflict message's Reload button calls \`router.refresh()\`. Once the server returns a newer \`updated_at\` than the one the form holds, the form switches to the server's values and version (\`formView\` in \`apps/web/src/lib/form-state.ts\`); until then the user's input is kept.`
- After it, add a bullet:
  `- A missing or blank \`loaded_updated_at\` returns "This form is out of date. Reload and try again." (\`STALE_FORM_TEXT\` in \`apps/web/src/lib/optimistic-update.ts\`) without a database call.`
- Wrap lines near 100 columns like the rest of the file; use plain hyphens and colons only.

### Step 2: Change How to Use step 3

- Replace `3. Edit any item and save. On a conflict, reload and reapply the change.` with
  `3. Edit any item and save. On a conflict, click Reload: the form shows the latest saved version; reapply the change and save.`

### Step 3: Add the Testing note

- Under "Testing", extend the `host-content.integration.test.ts` bullet (or add a bullet after it) with:
  `The integration tests (\`host-content.integration.test.ts\`, \`login.integration.test.ts\`) delete the properties they create in a \`finally\` block, which cascades their units, kb entries and conversations, so repeated runs leave the \`property\` and \`property_unit\` counts unchanged.`

### Step 4: Format and check

- Run `yarn prettier --write apps/web/app_docs/host-content-edits.md`, then confirm no em-dash with `grep -n "$(printf '\342\200\224')" apps/web/app_docs/host-content-edits.md` (must print nothing).

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `git diff origin/develop --name-only | grep apps/web/app_docs/host-content-edits.md` - the doc is now in the branch diff.
- `grep -n "router.refresh()" apps/web/app_docs/host-content-edits.md && grep -n "This form is out of date. Reload and try again." apps/web/app_docs/host-content-edits.md && grep -n "click Reload: the form shows the latest saved version; reapply the change and save." apps/web/app_docs/host-content-edits.md && grep -n "delete the properties they create" apps/web/app_docs/host-content-edits.md` - all four notes present.
- `grep -n "$(printf '\342\200\224')" apps/web/app_docs/host-content-edits.md` - prints nothing.
- `yarn prettier --check .` - formatting passes.
- `yarn knip` - unchanged (no code touched).

## Patch Scope

**Lines of code to change:** about 8 lines of Markdown
**Risk level:** low
**Testing required:** Documentation only: prettier check, grep for the four notes and for em-dashes; no code or database change.
