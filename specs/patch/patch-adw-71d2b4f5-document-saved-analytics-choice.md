# Patch: Document the saved analytics choice on `/privacy`

## Metadata

adw_id: `71d2b4f5`
review_change_request: `Issue #1: Spec step 6 (Update the documentation) was not implemented. apps/web/app_docs/analytics.md is not in the diff against origin/develop and no commit on this branch touches it. Its 'Specifications' list has only the issue 270 plan, 'Changing it' still says only that /privacy has the same Accept and Decline buttons, and 'Tests' does not list consent-buttons.dom.test.tsx. Resolution: Edit apps/web/app_docs/analytics.md on this branch: (1) under 'Specifications', add specs/issue-296-adw-71d2b4f5-sdlc_planner-show-saved-analytics-choice.md; (2) in the 'Changing it' bullet, say that /privacy marks the stored choice (its button is disabled and solid, the other stays enabled), confirms a save with 'Saved. You accepted analytics.' or 'Saved. You declined analytics.', and refreshes the current-choice line; (3) under 'Tests', add src/app/analytics/consent-buttons.dom.test.tsx with a short description. No code change is needed. Then run yarn prettier --check . and yarn check:em-dash. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-296-adw-71d2b4f5-sdlc_planner-show-saved-analytics-choice.md`
**Issue:** Step 6 of the spec was skipped: `apps/web/app_docs/analytics.md` does not describe the new
behaviour of the buttons on `/privacy`, the spec or the new test file.
**Solution:** Make three small edits to that document. The code and its tests are already on the
branch and do not change.

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/analytics.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Add the spec under "Specifications"

- After the issue 270 entry, add:

```md
- specs/issue-296-adw-71d2b4f5-sdlc_planner-show-saved-analytics-choice.md
```

### Step 2: Describe the behaviour under "Changing it"

- In "Where the choice is stored", replace the whole "Changing it" bullet with:

```md
- **Changing it:** `/privacy` has the same Accept and Decline buttons and marks the stored choice:
  its button is disabled and solid, the other one stays enabled. A save is confirmed with "Saved. You
  accepted analytics." or "Saved. You declined analytics." and refreshes the current-choice line. A
  signed-in user reaches the page through "Analytics choice" in the profile menu; anyone can use the
  "Privacy" link on the home page or the login card.
```

- Leave the next bullet as it is; it already covers a failed save.

### Step 3: List the test file under "Tests"

- After the `consent-banner.dom.test.tsx` entry, add:

```md
- `src/app/analytics/consent-buttons.dom.test.tsx`: the marked choice, the confirmation and refresh
  after a save, and a failed save.
```

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `git diff --stat` - only `apps/web/app_docs/analytics.md` changed, besides this plan
- `yarn prettier --check .` - formatting
- `yarn check:em-dash` - no em-dash in tracked files (stage new files first)

The typecheck, lint, test and build commands of the spec are not repeated: no code changes. The
lefthook hooks still run on commit and push.

## Patch Scope

**Lines of code to change:** 0 (about 10 lines of documentation)
**Risk level:** low
**Testing required:** formatting and em-dash checks only
