# Patch: Escape the em-dash pattern in the em-dash grep validation commands

## Metadata

adw_id: `2c65dd22`
review_change_request: `Issue #2: The spec's last Validation Command must print nothing, but it exits 0 and prints one line: specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md:379. The spec's own copy of the grep command contains a literal em-dash as the search pattern. That fails the criterion and breaks the profile's Protected rule 'No em-dashes in any file' in a file this branch adds. No other added line in the diff contains an em-dash. Resolution: Fixable by a patch on this branch. In the spec's Validation Commands, replace the literal em-dash pattern with an escape that does not itself contain the character, for example grep -rnP '\x{2014}' <files>. Re-run it and confirm it prints nothing. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md`
**Issue:** The spec's last Validation Command (line 379) uses a literal em-dash (U+2014) as its
grep pattern, and the spec itself is in the grepped file list, so the check matches its own line and
prints it. That fails "must print nothing" and puts an em-dash in a file this branch adds. The
untracked patch plan `specs/patch/patch-adw-2c65dd22-other-unit-secrets-step-10-docs.md` (line 136)
has the same literal em-dash in its grep pattern and would carry the same defect into the branch
once committed.
**Solution:** Replace the literal character in both grep commands with the PCRE escape `\x{2014}`
(`grep -rnP`), which matches an em-dash without containing one. No code, test or doc change.

## Files to Modify

Use these files to implement the patch:

- `specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md` (line 379 only)
- `specs/patch/patch-adw-2c65dd22-other-unit-secrets-step-10-docs.md` (line 136 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Fix the spec's last Validation Command

- In `specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md` line 379, change
  `grep -rn "<em-dash>" ...` to `grep -rnP '\x{2014}' ...`, keeping the same five file paths and the
  trailing ` - must print nothing (no em-dashes).`
- Use the Edit tool with the exact line; do not type the U+2014 character anywhere in the new text.

### Step 2: Fix the same pattern in the step-10 patch plan

- In `specs/patch/patch-adw-2c65dd22-other-unit-secrets-step-10-docs.md` line 136, change
  `grep -n "<em-dash>\|never a leak\|no unit mention before it" ...` to
  `grep -nP '\x{2014}|never a leak|no unit mention before it' ...` (PCRE alternation `|`, not `\|`),
  same two files and the same ` - must print nothing.` suffix.

### Step 3: Format and verify

- `yarn prettier --write specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md specs/patch/patch-adw-2c65dd22-other-unit-secrets-step-10-docs.md specs/patch/patch-adw-2c65dd22-escape-em-dash-grep.md`
- Run the Validation commands below and confirm the grep prints nothing.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -rnP '\x{2014}' apps/guest-communication-agent/src/tenant-agent/unit-secrets.ts apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md apps/web/src/lib/kb-warnings.ts apps/web/app_docs/host-content-edits.md specs/issue-136-adw-2c65dd22-sdlc_planner-other-unit-secret-attribution.md specs/patch/` - must print nothing (exit 1).
- `git diff origin/develop -U0 | grep -nP '^\+.*\x{2014}'` - must print nothing (no em-dash on any added line).
- `yarn prettier --check .`
- `yarn knip`

## Patch Scope

**Lines of code to change:** 2 lines of Markdown in two spec files, no code.
**Risk level:** low
**Testing required:** the escaped em-dash grep over the spec, the patch plans and the issue's files
prints nothing; formatting and knip still pass. No unit, build or database test is affected
(no code or `supabase/` change).
