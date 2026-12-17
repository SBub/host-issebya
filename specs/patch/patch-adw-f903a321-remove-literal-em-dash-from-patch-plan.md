# Patch: Remove the literal em-dash from the follow-up patch plan

## Metadata

adw_id: `f903a321`
review_change_request: `Triage run_defect: the CI check job fails at its first step, "No em-dashes", because specs/patch/patch-adw-f903a321-document-online-eval-follow-ups.md Validation item 3 contains a literal U+2014 character.`

## Issue Summary

**Original Spec:** `specs/patch/patch-adw-f903a321-document-online-eval-follow-ups.md`
**Issue:** The CI `check` job's "No em-dashes" step runs `git grep -n $'\xe2\x80\x94' -- .` over the whole tree. Line 68 of `specs/patch/patch-adw-f903a321-document-online-eval-follow-ups.md` (Validation item 3) holds a literal em-dash inside its `grep` command, so the step fails before lint and tests run. It is the only match in the tree; base CI on merge-base a9cb733 is green.
**Solution:** Rewrite that one validation item so the character is written as its byte escape `$'\xe2\x80\x94'` instead of the literal glyph. Change nothing else.

## Files to Modify

- `specs/patch/patch-adw-f903a321-document-online-eval-follow-ups.md` (line 68 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Replace Validation item 3

- In `specs/patch/patch-adw-f903a321-document-online-eval-follow-ups.md`, line 68, replace the whole line with:
  ``3. `grep -n $'\xe2\x80\x94' apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` returns nothing``
- Keep the numbering, indentation and every other line of the file unchanged. Do not type the literal glyph anywhere.

### Step 2: Confirm the tree is clean of em-dashes

- Run `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .`; it must print nothing and exit 1.

### Step 3: Commit and push

- Commit without a scope (a `specs/` change), for example `fix: drop literal em-dash from online eval patch plan`. Never pass `--no-verify`; let lefthook run.
- Push the branch so CI runs again.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .` prints nothing and exits 1.
2. `yarn prettier --check .`
3. `yarn turbo run lint` and `yarn turbo run typecheck`
4. `yarn knip`
5. `yarn turbo run test`

## Patch Scope

**Lines of code to change:** 1
**Risk level:** low
**Testing required:** em-dash grep over the tree, then the repo-root checks from the profile's Tests section (format, lint, typecheck, dead code, unit tests); no code or database change, so no build or pgTAP run is needed.
