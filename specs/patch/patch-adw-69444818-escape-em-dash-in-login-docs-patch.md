# Patch: Escape the U+2014 character in the login docs patch plan's validation grep

## Metadata

adw_id: `69444818`
review_change_request: `Issue #1: specs/patch/patch-adw-69444818-add-web-login-docs.md line 108 contains a literal U+2014 character inside the grep command meant to check for em-dashes. The file is untracked on this branch and will be committed with this run; the profile's Protected section and spec step 14 say no em-dashes in any file. Replace the literal with an escape so the command still checks the same thing, then confirm that grepping that file, apps/web/app_docs/login.md and docs/conditional-docs.md for U+2014 prints nothing. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-8-adw-69444818-sdlc_planner-web-app-email-otp-login.md`
**Issue:** `specs/patch/patch-adw-69444818-add-web-login-docs.md:108` writes the U+2014 character
literally inside its own validation command (`grep -rn $'<U+2014>' ...`). It is the only occurrence of
U+2014 in any file this branch adds or changes, so the "no em-dashes" rule fails on a file of this run.
**Solution:** Rewrite that one command to match the character by its UTF-8 bytes,
`LC_ALL=C grep -rn $'\xe2\x80\x94' ...`, so the file no longer contains the character while the check
still works. The `$'...'` form is expanded by the shell and works with both BSD (macOS) and GNU grep;
do not use `grep -P`.

## Files to Modify

- `specs/patch/patch-adw-69444818-add-web-login-docs.md` (line 108 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Replace the literal character on line 108

- In `specs/patch/patch-adw-69444818-add-web-login-docs.md`, change line 108 to exactly:
  ``- `LC_ALL=C grep -rn $'\xe2\x80\x94' apps/web/app_docs/login.md docs/conditional-docs.md` - must print nothing (no em-dashes).``
- Change nothing else in that file or any other file. Do not type the U+2014 character anywhere,
  including in a commit message; refer to it as "U+2014".

### Step 2: Format the edited files

- `yarn prettier --write specs/patch/patch-adw-69444818-add-web-login-docs.md specs/patch/patch-adw-69444818-escape-em-dash-in-login-docs-patch.md`

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `LC_ALL=C grep -n $'\xe2\x80\x94' specs/patch/patch-adw-69444818-add-web-login-docs.md apps/web/app_docs/login.md docs/conditional-docs.md; test $? -eq 1` (must print nothing and exit 1)
- `LC_ALL=C grep -rn $'\xe2\x80\x94' specs/patch/ specs/issue-8-adw-69444818-sdlc_planner-web-app-email-otp-login.md; test $? -eq 1` (also covers this new plan and the other untracked patch plan)
- `yarn prettier --check .`
- `yarn knip`
- `yarn turbo run typecheck --filter=./apps/web && yarn turbo run lint --filter=./apps/web && yarn turbo run test --filter=./apps/web && yarn turbo run build --filter=./apps/web`

## Patch Scope

**Lines of code to change:** 1
**Risk level:** low
**Testing required:** the U+2014 grep over the three named files and every patch plan returns nothing;
prettier and the apps/web checks stay green. No `supabase/` change, so no local Supabase run.
