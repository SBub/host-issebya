# Patch: Drop the literal em-dash from the issue 68 spec

## Metadata

adw_id: `2b18ee8d`
review_change_request: `Triage: run_defect: CI 'No em-dashes' step fails on the literal em-dash (U+2014) on line 225 of specs/issue-68-adw-2b18ee8d-sdlc_planner-outbox-tests-isolate-from-worker.md`

## Issue Summary

**Original Spec:** `specs/issue-68-adw-2b18ee8d-sdlc_planner-outbox-tests-isolate-from-worker.md`
**Issue:** Line 225 of the spec, in step "8. Validate", writes the em-dash character literally inside
the instruction `grep -rn "<em-dash>"`. CI's `check` job runs `git grep` for U+2014 over every file
outside `apps/guest-communication-agent` and fails on it (the review already flagged it as issue 3).
`LC_ALL=C git grep -n $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent'` reports only that one
line.
**Solution:** Reword the grep instruction so it names the character by its escaped byte sequence
instead of the literal glyph. Note: the example in the request (`grep -rn $'<em-dash>'`) would still
contain the literal character, so use the escape form `$'\xe2\x80\x94'` (ASCII only) and name the
character in words. Keep the rest of the sentence unchanged.

## Files to Modify

- `specs/issue-68-adw-2b18ee8d-sdlc_planner-outbox-tests-isolate-from-worker.md` (line 225 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Reword line 225 of the spec

- Replace the fragment ``Run `grep -rn "<literal em-dash>" ` over the changed files to`` with
  ``Run `grep -rn $'\xe2\x80\x94'` (the em-dash character, U+2014) over the changed files to``.
- Keep the surrounding text (`- Run every command under `Validation Commands`.` before it, and
  `confirm no em-dashes. Confirm ...` on the next lines) exactly as it is. Let prettier rewrap the
  paragraph if the line grows past the print width.
- Touch no other file and no other line.

### Step 2: Verify and commit

- Run the Validation commands below.
- Commit only the spec file (and this patch plan) with `chore: drop the em-dash from the issue 68 spec`
  (no scope: a `specs/` change). Never pass `--no-verify`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `LC_ALL=C git grep -n $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent'; echo "exit=$?"`
   prints no match and `exit=1`.
2. `yarn prettier --check .` passes (the spec is markdown, in prettier's scope).
3. `git diff --stat` shows only the spec file (plus this patch plan) changed.

## Patch Scope

**Lines of code to change:** 1 (2 if prettier rewraps)
**Risk level:** low
**Testing required:** em-dash `git grep` returns nothing, and `yarn prettier --check .` passes. The
change is docs-only, so no build, unit or database tests are affected.
