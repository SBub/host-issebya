# Patch: Remove literal em-dashes from two key-box patch plans

## Metadata

adw_id: `c3b233ef`
review_change_request: `Issue #2: Two patch plans added on this branch contain a literal em-dash (U+2014), in a grep pattern that checks for em-dashes. The CI step 'No em-dashes' runs LC_ALL=C git grep -n $'\xe2\x80\x94' -- . and fails on any match. Rewrite the grep checks so the files no longer contain the character, confirm the CI grep prints nothing, and commit. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md`
**Issue:** `specs/patch/patch-adw-c3b233ef-finish-key-box-docs-known-gap-and-cost.md` (line 69) and
`specs/patch/patch-adw-c3b233ef-update-key-box-leak-docs.md` (line 74) each hold a `grep -n '<U+2014>' ...`
check written with the literal em-dash character. The profile's Protected section forbids em-dashes in
any file, and the CI step `No em-dashes` in `.github/workflows/ci.yml`
(`LC_ALL=C git grep -n $'\xe2\x80\x94' -- .`) matches both lines, so the branch fails CI.
**Solution:** Replace the literal character in both grep patterns with the byte-escape form the CI
step uses (`LC_ALL=C grep -n $'\xe2\x80\x94' <files>`). The check keeps its meaning and the files no
longer contain the character. No other line changes.

## Files to Modify

- `specs/patch/patch-adw-c3b233ef-finish-key-box-docs-known-gap-and-cost.md`
- `specs/patch/patch-adw-c3b233ef-update-key-box-leak-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rewrite the check in the known-gap-and-cost patch plan

- In `specs/patch/patch-adw-c3b233ef-finish-key-box-docs-known-gap-and-cost.md` line 69, replace the
  line with:
  ``- `LC_ALL=C grep -n $'\xe2\x80\x94' apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` ``
- Use the Edit tool (or a byte-exact edit); do not retype any other line.

### Step 2: Rewrite the check in the update-key-box-leak-docs patch plan

- In `specs/patch/patch-adw-c3b233ef-update-key-box-leak-docs.md` line 74, replace the line with:
  ``- No em-dashes in either file (`LC_ALL=C grep -n $'\xe2\x80\x94' apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` prints nothing).``

### Step 3: Commit only the em-dash fix

- The working tree also holds an unrelated uncommitted change
  (`apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` and
  `specs/patch/patch-adw-c3b233ef-apply-key-box-docs-baseline-numbers.md`) from another patch; do not
  stage them in this commit.
- Stage the two edited patch plans and this patch plan
  (`specs/patch/patch-adw-c3b233ef-remove-em-dash-from-patch-plans.md`) by path, then commit with no
  scope (a `specs/` change): `fix: remove em-dashes from key-box patch plans`. Never pass `--no-verify`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .` prints nothing (exit status 1, no matches).
2. `yarn prettier --check .`
3. `yarn knip`
4. `git show --stat HEAD` lists only the two edited patch plans and this patch plan.

## Patch Scope

**Lines of code to change:** 2
**Risk level:** low
**Testing required:** The CI em-dash grep returns no match and prettier passes; no code or test
changes, so typecheck, lint, unit tests and build are unaffected (lefthook still runs them on commit
and push).
