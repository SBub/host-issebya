# Patch: Escape the em-dash in the spec's no-em-dash validation command

## Metadata

adw_id: `55c6425d`
review_change_request: `Issue #1: the spec specs/issue-126-adw-55c6425d-sdlc_planner-fix-online-eval-consent-follow-ups.md contains a literal em-dash (U+2014) on line 151, inside its own validation command (a grep whose pattern is the literal character). The profile's Protected section says "No em-dashes in any file" and origin/develop has none, so this branch adds the first one; running that command verbatim prints this very line although the spec says it "must print nothing". Resolution: replace the literal character with an escape that does not contain it, for example grep -rnP '\x{2014}' ..., then run the command again to confirm it prints nothing. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-126-adw-55c6425d-sdlc_planner-fix-online-eval-consent-follow-ups.md`
**Issue:** Line 151 of the spec (its last Validation Command) uses a bash `$'...'` string holding the literal U+2014 character as the grep pattern. That puts the repository's only em-dash into the spec, breaking the Protected rule "No em-dashes in any file", and the command matches its own line, so its "must print nothing" criterion can never pass.
**Solution:** Rewrite that one command to use the PCRE escape `\x{2014}` (`grep -rnP '\x{2014}' ...`), which matches the character without containing it. Verified locally: the macOS `grep` in this environment accepts `-P` with `\x{2014}` (note: `git grep -P` rejects `\x{2014}`, so use plain `grep`). Change nothing else.

## Files to Modify

- `specs/issue-126-adw-55c6425d-sdlc_planner-fix-online-eval-consent-follow-ups.md` (line 151 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Replace the literal em-dash pattern on line 151

- In the spec's `## Validation Commands`, change the bullet so the command reads exactly:
  ``- `grep -rnP '\x{2014}' supabase/migrations supabase/tests apps/guest-communication-agent/app_docs apps/guest-communication-agent/src apps/guest-communication-agent/evals specs/issue-126-*` - no em-dashes (must print nothing).``
- That is: `grep -rn $'<U+2014>'` becomes `grep -rnP '\x{2014}'`. Keep the paths, the description and the rest of the file unchanged. Edit with a tool that does not retype the character (for example the Edit tool matching the `grep -rn $'` prefix of that line).

### Step 2: Confirm no em-dash remains anywhere on the branch

- Run the rewritten command; it must print nothing (exit status 1).
- Run `grep -rnP '\x{2014}' specs/patch/patch-adw-55c6425d-*` too, so this patch plan itself carries none.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -rnP '\x{2014}' supabase/migrations supabase/tests apps/guest-communication-agent/app_docs apps/guest-communication-agent/src apps/guest-communication-agent/evals specs/issue-126-* specs/patch/patch-adw-55c6425d-*` - must print nothing.
- `git diff origin/develop -U0 | grep -nP '\x{2014}'` - must print nothing (the branch adds no em-dash).
- `yarn prettier --check .` - formatting of the edited spec.
- `yarn knip` - dead code (unchanged, run as part of the commit hooks).

## Patch Scope

**Lines of code to change:** 1 (one line of a Markdown spec)
**Risk level:** low
**Testing required:** Only the grep checks and `yarn prettier --check .`; no source, migration or test changes, so typecheck, lint, unit, build and pgTAP are unaffected.
