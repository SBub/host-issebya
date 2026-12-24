# Patch: Escape the em-dash in the baseline-numbers patch plan

## Metadata

adw_id: `c3b233ef`
review_change_request: `Issue #1: The untracked patch plan specs/patch/patch-adw-c3b233ef-apply-key-box-docs-baseline-numbers.md contains a literal em-dash on line 59, in the Step 4 check command. The profile's Protected section says "No em-dashes in any file". Replace the literal character in the grep command with a form that does not contain it, then confirm grep -rnP '\x{2014}' specs/ apps/guest-communication-agent/app_docs/ apps/guest-communication-agent/src/tenant-agent/ prints nothing. Do not quote the character in any new patch plan. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md`
**Issue:** Line 59 of the untracked `specs/patch/patch-adw-c3b233ef-apply-key-box-docs-baseline-numbers.md`
holds a `grep -n '<U+2014>' ...` check written with the literal em-dash character. The profile's
Protected section forbids em-dashes in any file, and the CI step `No em-dashes`
(`LC_ALL=C git grep -n $'\xe2\x80\x94' -- .`) would match it once the file is committed. It is the only
match under `specs/`, the key-box app docs and `src/tenant-agent/`.
**Solution:** Rewrite that one check with the byte-escape form the CI step uses
(`LC_ALL=C grep -n $'\xe2\x80\x94' <file>`), the same fix commit 5459786 applied to the two earlier
key-box patch plans. The check keeps its meaning; the file no longer contains the character.

## Files to Modify

- `specs/patch/patch-adw-c3b233ef-apply-key-box-docs-baseline-numbers.md` (line 59 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rewrite the Step 4 check on line 59

- In `specs/patch/patch-adw-c3b233ef-apply-key-box-docs-baseline-numbers.md`, replace line 59 (and
  keep line 60, `  nothing.`, as is) so the bullet reads:
  ``- `LC_ALL=C grep -n $'\xe2\x80\x94' apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` prints``
- Use the Edit tool with the line's exact current text as `old_string`; do not retype any other line
  and do not write the character itself anywhere.

### Step 2: Confirm no em-dash remains

- `grep -rnP '\x{2014}' specs/ apps/guest-communication-agent/app_docs/ apps/guest-communication-agent/src/tenant-agent/`
  prints nothing.
- Leave the uncommitted `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` change
  untouched; it belongs to the baseline-numbers patch this plan file describes.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `grep -rnP '\x{2014}' specs/ apps/guest-communication-agent/app_docs/ apps/guest-communication-agent/src/tenant-agent/` prints nothing.
2. `LC_ALL=C git grep -n --untracked $'\xe2\x80\x94' -- .` prints nothing (exit status 1).
3. `yarn prettier --check .`
4. `yarn knip`

## Patch Scope

**Lines of code to change:** 1
**Risk level:** low
**Testing required:** The em-dash greps return no match and prettier passes. No code or test changes,
so typecheck, lint, unit tests and build are unaffected (lefthook still runs them on commit and push).
