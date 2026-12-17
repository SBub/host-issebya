# Patch: Remove the literal em-dash from the issue 128 spec grep example

## Metadata

adw_id: `ff710de4`
review_change_request: `Issue #1: Line 318 of specs/issue-128-adw-ff710de4-sdlc_planner-single-source-busy-nights-followups.md contains a literal em-dash (U+2014) inside the grep example. That sentence itself says to use the escape, never the literal character. This breaks the profile's Protected rule 'No em-dashes in any file' and the spec's own rule. Resolution: replace the literal em-dash on line 318 with an escape sequence written as text, then confirm the branch diff holds no em-dash. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-128-adw-ff710de4-sdlc_planner-single-source-busy-nights-followups.md`
**Issue:** Line 318 of the spec (step 9, last bullet) writes the em-dash check as a `grep -rn $'<U+2014>' <files>` command with the literal U+2014 character between the quotes. It is the only em-dash in any file the branch changes versus `origin/develop`, and it violates the profile's Protected rule "No em-dashes in any file".
**Solution:** Rewrite only that grep pattern so the em-dash is expressed as a byte escape in plain ASCII text: `grep -rn $'\xe2\x80\x94' <files>` (the UTF-8 bytes of U+2014; works in both zsh and the macOS bash 3.2, unlike a backslash-u escape). Same kind of fix as commit 082444b on issue 127.

## Files to Modify

Use these files to implement the patch:

- `specs/issue-128-adw-ff710de4-sdlc_planner-single-source-busy-nights-followups.md` (line 318 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Replace the literal em-dash on line 318

- Line 318 currently reads (with `<U+2014>` standing for the literal character):
  ``- Check every touched file for em-dashes: `grep -rn $'<U+2014>' <files>` (the escape, never the literal character) must print nothing.``
- Change it to:
  ``- Check every touched file for em-dashes: `grep -rn $'\xe2\x80\x94' <files>` (the escape, never the literal character) must print nothing.``
- Use the Edit tool on that exact line; touch no other line in the spec and no other file.

### Step 2: Confirm no em-dash remains on the branch

- Run the Validation commands below; both em-dash checks must print nothing.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `grep -n $'\xe2\x80\x94' specs/issue-128-adw-ff710de4-sdlc_planner-single-source-busy-nights-followups.md` - must print nothing.
2. `git diff origin/develop --name-only | xargs grep -ln $'\xe2\x80\x94'` - must print nothing (also covers this patch plan once committed).
3. `yarn prettier --check .` - the only check the profile's Tests section applies to a `specs/`-only Markdown change; must pass.

## Patch Scope

**Lines of code to change:** 1
**Risk level:** low
**Testing required:** em-dash greps over the branch diff and `yarn prettier --check .`; no code, schema or test changes, so typecheck, lint, knip, unit, build and database checks are unaffected.
