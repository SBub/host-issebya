# Patch: Remove the literal em-dash from the docs patch plan's grep commands

## Metadata

adw_id: `3f36dcfc`
review_change_request: `Issue #1: specs/patch/patch-adw-3f36dcfc-availability-quote-follow-ups-docs.md has the em-dash character on lines 55 and 64, inside its grep verification commands. The profile's Protected section and the spec's Notes say: no em-dashes in any file. Rewrite both grep commands so the file has no literal em-dash (for example grep -nP '\x{2014}' <files>), then confirm grep -rnP '\x{2014}' specs/ apps/*/app_docs docs/ returns nothing. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-114-adw-3f36dcfc-sdlc_planner-availability-quote-follow-ups.md`
**Issue:** The untracked docs patch plan `specs/patch/patch-adw-3f36dcfc-availability-quote-follow-ups-docs.md` contains the em-dash character (U+2014) literally on line 55 (Step 5) and line 64 (Validation), as the search pattern of `grep -n "<em-dash>"`. The profile's Protected rule "No em-dashes in any file" applies to every file, including plans.
**Solution:** Replace the literal character in both commands with the PCRE escape `\x{2014}` (`grep -nP '\x{2014}' ...`), which matches the same character without writing it. No other file changes.

## Files to Modify

- `specs/patch/patch-adw-3f36dcfc-availability-quote-follow-ups-docs.md` (lines 55 and 64 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rewrite the Step 5 grep command (line 55)

- Replace the line ``- `grep -n "<em-dash>" <the four files>` returns nothing.`` with:
  ``- `grep -nP '\x{2014}' <the four files>` returns nothing (no em-dash character).``

### Step 2: Rewrite the Validation grep command (line 64)

- Replace the line's command `grep -n "<em-dash>" apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md apps/web/app_docs/login.md apps/web/app_docs/host-content-edits.md docs/conditional-docs.md` with
  `grep -nP '\x{2014}' apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md apps/web/app_docs/login.md apps/web/app_docs/host-content-edits.md docs/conditional-docs.md`, keeping the trailing ` - returns nothing.`
- Leave every other line of the file unchanged.

### Step 3: Format

- Run `yarn prettier --write specs/patch/patch-adw-3f36dcfc-availability-quote-follow-ups-docs.md` only if `yarn prettier --check .` reports it.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `grep -rnP '\x{2014}' specs/ apps/*/app_docs docs/` - returns nothing.
- `grep -nP '\x{2014}' apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md apps/web/app_docs/login.md apps/web/app_docs/host-content-edits.md docs/conditional-docs.md` - returns nothing (the rewritten command itself still runs).
- `yarn prettier --check .` - formatting.
- `yarn knip` - unchanged (Markdown only).

## Patch Scope

**Lines of code to change:** 2 lines of Markdown, no code
**Risk level:** low
**Testing required:** grep and formatting checks only; no code, SQL or tests change
