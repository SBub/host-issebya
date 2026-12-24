# Patch: Drop literal em-dashes from the issue 48 spec

## Metadata

adw_id: `c2816ad8`
review_change_request: `Triage run_defect: specs/issue-48-adw-c2816ad8-sdlc_planner-kb-sweeper-event-id-dedupe.md has a literal em-dash (U+2014) on lines 273 and 320, inside quoted grep patterns. The CI 'No em-dashes' step (LC_ALL=C git grep -n $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent' in .github/workflows/ci.yml) fails on them. Replace the literal character on both lines without changing what they mean. Change no other file.`

## Issue Summary

**Original Spec:** `specs/issue-48-adw-c2816ad8-sdlc_planner-kb-sweeper-event-id-dedupe.md`
**Issue:** Lines 273 and 320 of this run's spec each hold the literal U+2014 character as the pattern of a `grep -rn "..."` command, so the CI `check` job's "No em-dashes" step matches them and fails. `develop` has no matches; the failure comes only from this file.
**Solution:** Rewrite the pattern on both lines as the ANSI-C quoted byte escape `$'\xe2\x80\x94'` (the same form CI uses), so the lines describe the same check without containing the character.

## Files to Modify

- `specs/issue-48-adw-c2816ad8-sdlc_planner-kb-sweeper-event-id-dedupe.md` (lines 273 and 320 only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rewrite line 273

- Replace the whole line with exactly this text (the `\xe2\x80\x94` is the literal escape text, not the character):

  ```md
  - No em-dashes anywhere (`grep -rn $'\xe2\x80\x94'` over the changed files prints nothing).
  ```

### Step 2: Rewrite line 320

- Replace only the quoted pattern after `grep -rn` with `$'\xe2\x80\x94'`, keeping the same path list in the same order and the same trailing text. The line becomes exactly:

  ```md
  - `grep -rn $'\xe2\x80\x94' apps/guest-communication-agent/src/tenant-agent apps/web/src/lib/kb-events.ts apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md supabase/app_docs/guest-conversation-agent-rls.md supabase/migrations supabase/tests/kb_embedding.test.sql specs/issue-48-adw-c2816ad8-sdlc_planner-kb-sweeper-event-id-dedupe.md` - prints nothing (no em-dashes).
  ```

- Write the backslash escapes literally (the Edit tool, or a Python replacement of the U+2014 character); never let a shell expand `$'\xe2\x80\x94'` back into the character while writing.

### Step 3: Commit

- Commit only that file with the message `fix: drop literal em-dashes from issue 48 spec` (no scope: the change is under `specs/`; no `Co-Authored-By` line). Let lefthook run; never pass `--no-verify`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `LC_ALL=C git grep -n $'\xe2\x80\x94' -- . ':!apps/guest-communication-agent'; echo "exit=$?"` - prints no match and `exit=1`.
2. `git diff --stat HEAD~1` (after commit) or `git diff --stat` (before) - only `specs/issue-48-adw-c2816ad8-sdlc_planner-kb-sweeper-event-id-dedupe.md` changed, 2 lines.
3. `yarn prettier --check .` - passes.
4. `yarn turbo run lint` and `yarn turbo run typecheck` and `yarn knip` - pass (repo-root/specs-only change, so unfiltered); these are also what the lefthook pre-commit runs on the commit in Step 3, which must succeed.

## Patch Scope

**Lines of code to change:** 2 (markdown only)
**Risk level:** low
**Testing required:** The CI em-dash grep returns no match; prettier, lint, typecheck and knip pass via the lefthook commit hooks. No code or database change, so unit and pgTAP tests are unaffected.
