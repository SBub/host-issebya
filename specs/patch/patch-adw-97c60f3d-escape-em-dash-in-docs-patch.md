# Patch: Escape the U+2014 character in the docs patch plan's validation grep

## Metadata

adw_id: `97c60f3d`
review_change_request: `Issue #1: specs/patch/patch-adw-97c60f3d-add-guest-conversation-docs.md line 129 contains a literal U+2014 character in the grep pattern of its em-dash validation command. The profile's Protected section says no em-dashes in any file, and the grep for U+2014 over git diff origin/develop --name-only matches only this line. Replace the literal with an escaped form so no file contains the character, never write the literal in a new plan, then re-run the grep and confirm it finds nothing. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-2-adw-97c60f3d-sdlc_planner-guest-conversation-tables-rls.md`
**Issue:** `specs/patch/patch-adw-97c60f3d-add-guest-conversation-docs.md:129` writes the U+2014 character
literally inside its own validation command (`! grep -n "<U+2014>" ...`). It is the only occurrence of
U+2014 in any file this branch changes relative to `origin/develop`, so the "no em-dashes" rule from the
profile's Protected section fails on a file the branch adds.
**Solution:** Rewrite that one command to match the character by its UTF-8 bytes,
`! LC_ALL=C grep -n $'\xe2\x80\x94' ...`, so the file no longer contains the character while the check
still works. Use the byte-escaped form, not `grep -P '\x{2014}'`: macOS ships BSD grep, and when grep runs
via `xargs` (outside the shell's grep wrapper) it rejects `-P` with `invalid option -- P`. The `$'...'`
form is expanded by the shell and works with both BSD and GNU grep.

## Files to Modify

- `specs/patch/patch-adw-97c60f3d-add-guest-conversation-docs.md` (line 129 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Replace the literal character on line 129

- In `specs/patch/patch-adw-97c60f3d-add-guest-conversation-docs.md`, change line 129 to exactly:
  ``- `! LC_ALL=C grep -n $'\xe2\x80\x94' supabase/app_docs/guest-conversation-agent-rls.md supabase/app_docs/tenant-core-schema.md docs/conditional-docs.md docs/design/multi-tenant.md` (no em-dashes)``
- Change nothing else in that file or any other file. Do not type the U+2014 character anywhere,
  including in a commit message; refer to it as "U+2014".

### Step 2: Format the edited file

- `yarn prettier --write specs/patch/patch-adw-97c60f3d-add-guest-conversation-docs.md specs/patch/patch-adw-97c60f3d-escape-em-dash-in-docs-patch.md`

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `git diff origin/develop --name-only -z | LC_ALL=C xargs -0 grep -n $'\xe2\x80\x94'; test $? -eq 1` (U+2014 in no changed file: grep must print nothing and exit 1)
- `LC_ALL=C grep -rn $'\xe2\x80\x94' specs/patch/; test $? -eq 1` (also covers this new plan before it is staged)
- `yarn prettier --check .`
- `yarn turbo run typecheck && yarn turbo run lint && yarn knip && yarn turbo run test && yarn turbo run build` (unfiltered: `specs/` only change)

## Patch Scope

**Lines of code to change:** 1
**Risk level:** low
**Testing required:** the U+2014 grep over every file changed against `origin/develop` returns nothing;
prettier and the unfiltered repo checks stay green. No database change, so no local Supabase run.
