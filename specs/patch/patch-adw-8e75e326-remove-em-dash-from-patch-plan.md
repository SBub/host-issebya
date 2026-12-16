# Patch: Remove the literal em-dash from the documentation patch plan

## Metadata

adw_id: `8e75e326`
review_change_request: `Issue #1: Line 151 of specs/patch/patch-adw-8e75e326-online-evals-documentation.md contains a literal em-dash (U+2014) inside a grep instruction. The profile's Protected list says "No em-dashes in any file". Replace it with an escape that contains no U+2014 character and confirm no untracked or modified file contains one. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-93-adw-8e75e326-sdlc_planner-online-evals-sample-replies.md`
**Issue:** Step 5 of `specs/patch/patch-adw-8e75e326-online-evals-documentation.md` (line 151) tells the reader to run a grep whose pattern is a literal U+2014 character. That makes the plan itself violate the "No em-dashes in any file" rule from `.adw/project.md` (Protected) and the issue's Acceptance criteria. It is the only file in the working tree that contains one.
**Solution:** Rewrite the grep pattern on line 151 as the escape `$'\u2014'` (zsh ANSI-C quoting, which expands to the character at run time while the file holds only ASCII). No other line changes.

## Files to Modify

- `specs/patch/patch-adw-8e75e326-online-evals-documentation.md` (line 151 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Replace the literal character on line 151

- In `specs/patch/patch-adw-8e75e326-online-evals-documentation.md`, line 151 currently reads
  ``- Run `yarn prettier --write` on the six files. Then run `grep -n $'<U+2014>'` on them and expect no output.``
  (where `<U+2014>` stands for the literal em-dash).
- Replace the literal character inside the quotes with the six ASCII characters `\u2014`, so the line becomes:
  ``- Run `yarn prettier --write` on the six files. Then run `grep -n $'\u2014'` on them and expect no output.``
- Do the edit with `perl -CSD -i -pe 's/\x{2014}/\\u2014/g' specs/patch/patch-adw-8e75e326-online-evals-documentation.md`; change nothing else in the file. Do NOT type the escape into the Edit or Write tool: their JSON input decodes a backslash-u escape back into the literal em-dash, which is how the character got into the file.

### Step 2: Confirm no em-dash remains in the branch's work

- Run `git ls-files -o -m --exclude-standard | xargs grep -n $'\u2014'` from the worktree root (zsh) and expect no output.
- Run `git grep -n $'\u2014'` and expect no output (tracked files stay clean too).

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `git ls-files -o -m --exclude-standard | xargs grep -n $'\u2014'`: no output (exit status 1).
2. `git grep -n $'\u2014'`: no output.
3. `yarn prettier --check .`
4. `yarn knip`

## Patch Scope

**Lines of code to change:** 1 (one character in a Markdown spec file)
**Risk level:** low
**Testing required:** em-dash grep over modified, untracked and tracked files; prettier check and knip (no code changes, so typecheck, lint, unit tests and build are unaffected).
