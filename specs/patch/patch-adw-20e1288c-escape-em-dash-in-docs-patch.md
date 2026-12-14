# Patch: Escape the U+2014 character in the docs patch plan's em-dash check

## Metadata

adw_id: `20e1288c`
review_change_request: `Issue #1: specs/patch/patch-adw-20e1288c-document-guest-message-insert-recheck.md (untracked, written by this run's docs patch and due to be committed with it) contains a literal U+2014 character on line 45, inside the Step 4 check command. The .adw/project.md Protected section says no em-dashes in any file. Replace the literal with an escaped form, then confirm that searching that file for U+2014 finds nothing before committing it. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-24-adw-20e1288c-sdlc_planner-guest-message-insert-recheck-chat-rules.md`
**Issue:** `specs/patch/patch-adw-20e1288c-document-guest-message-insert-recheck.md:45` writes the U+2014
character literally inside its own Step 4 check (`grep -n "<U+2014>" ...`). The file is untracked and due
to be committed with this run's docs patch, so it would break the "no em-dashes in any file" rule from the
profile's Protected section. Every other changed file is already clean.
**Solution:** Rewrite that one command to match the character by its UTF-8 bytes,
`LC_ALL=C grep -n $'\xe2\x80\x94' ...`, so the file no longer contains the character while the check still
works. Use the byte-escaped form rather than `grep -P '\x{2014}'`: macOS ships BSD grep, which rejects
`-P` when run outside the shell's grep wrapper (same fix as
`specs/patch/patch-adw-97c60f3d-escape-em-dash-in-docs-patch.md`).

## Files to Modify

- `specs/patch/patch-adw-20e1288c-document-guest-message-insert-recheck.md` (line 45 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Replace the literal character on line 45

- In `specs/patch/patch-adw-20e1288c-document-guest-message-insert-recheck.md`, change line 45 to exactly:
  ``- `LC_ALL=C grep -n $'\xe2\x80\x94' supabase/app_docs/guest-conversation-agent-rls.md apps/web/app_docs/login.md` returns nothing.``
- Change nothing else in that file or any other file. Do not type the U+2014 character anywhere,
  including in a commit message; refer to it as "U+2014".

### Step 2: Format the edited files

- `yarn prettier --write specs/patch/patch-adw-20e1288c-document-guest-message-insert-recheck.md specs/patch/patch-adw-20e1288c-escape-em-dash-in-docs-patch.md`

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `LC_ALL=C grep -rn $'\xe2\x80\x94' specs/patch/; test $? -eq 1` (covers both untracked plans: grep must print nothing and exit 1)
- `git diff origin/develop --name-only -z | LC_ALL=C xargs -0 grep -n $'\xe2\x80\x94'; test $? -eq 1` (U+2014 in no tracked changed file)
- `yarn prettier --check .`
- `yarn turbo run typecheck && yarn turbo run lint && yarn knip && yarn turbo run test && yarn turbo run build` (unfiltered: `specs/` and docs only change)

## Patch Scope

**Lines of code to change:** 1
**Risk level:** low
**Testing required:** the U+2014 grep over `specs/patch/` and every file changed against `origin/develop`
returns nothing; prettier and the unfiltered repo checks stay green. No `supabase/migrations/` or
`supabase/tests/` change in this patch, so no new local Supabase run is needed for it.
