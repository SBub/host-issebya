# Patch: document the 10-message window of the stay gate

## Metadata

adw_id: `8b5e11d9`
review_change_request: `Issue #1: Spec step 3 (update the feature doc) is not implemented: apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md is not in the branch diff. Decision step (5) still says any guest message names a date and still says aboutStay scans every guest message; the test list has no Issue #188 entry. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-188-adw-8b5e11d9-sdlc_planner-scope-availability-guard-history-window.md`
**Issue:** Spec step 3 was skipped. `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`
decision step (5) (lines 110 to 117) still describes the stay gate `aboutStay` as scanning every
guest message, which now contradicts `availability-guard.ts` (it reads only the last
`GUEST_HISTORY` = 10 guest messages). The test list has no Issue #188 entry.
**Solution:** Edit only that doc: rewrite step (5) to name the 10-message window, drop the
contradicting sentence, and add an Issue #188 bullet after the Issue #183 bullet naming the new
tests and the flipped #177 case.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rewrite decision step (5)

- In the step (5) bullet (around lines 110 to 117), replace `or any guest message names a date`
  with `or one of the last 10 guest messages (`GUEST_HISTORY`, the same window as step (2)) names a date`
  (keep the backticks around `GUEST_HISTORY`).
- Delete the whole sentence `` `aboutStay` scans every guest message, not only the last `GUEST_HISTORY`: a stay named earlier still makes a later claim a stay claim. ``
  The bullet then ends with `... so "next weekend" is still held.`
- Rewrap the bullet's lines to the surrounding width (about 100 columns, four-space continuation indent).

### Step 2: Add the Issue #188 test-list entry

- Directly after the `- Issue #183: ...` bullet (line 184), add one bullet:
  `- Issue #188: `availability-guard.unit.test.ts` "reads only the last 10 guest messages for the stay gate (issue #188)" (an amenity reply is sent when the only stay message is the 11th newest, and held when it is the 10th); the #177 case "no stay within the last 10 guest messages" is now "neither re-checks nor holds on a stay older than the last 10 guest messages".`
- Use straight hyphens and commas only; never an em-dash.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - the doc is formatted (fix with `yarn prettier --write .` if not).
- `yarn check:em-dash` - no em-dash in any tracked file.
- `git diff --stat` shows `app_docs/tenant-agent-availability-quote.md` changed and no other file.
- Read step (5) of the doc: it no longer says "any guest message" or "scans every guest message".

## Patch Scope

**Lines of code to change:** about 6 (doc only)
**Risk level:** low
**Testing required:** formatting and em-dash checks; no code changes, so no unit, build or database tests are affected.
