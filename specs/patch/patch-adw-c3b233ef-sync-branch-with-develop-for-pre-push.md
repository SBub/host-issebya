# Patch: Bring develop into the key-box branch so pre-push passes

## Metadata

adw_id: `c3b233ef`
review_change_request: `Triage run_defect: the pre-push failure is not a bug in this run's code. The branch is 30 commits behind develop; the shared local Supabase database holds develop's migration 20261216225247_availability_quote_follow_ups.sql (get_public_unit now returns has_calendar_feeds and timezone), while this branch still has the older apps/web/tests/integration/login.integration.test.ts. Commit pending review changes, bring in origin/develop, resolve the docs conflict, keep evals/baseline.json, verify, push normally.`

## Issue Summary

**Original Spec:** `specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md`
**Issue:** `yarn turbo run test` (pre-push) fails in `apps/web` `tests/integration/login.integration.test.ts`
because the shared local database runs develop's newer `get_public_unit`, and this branch (7 ahead,
30 behind `origin/develop`) carries the older test. Nothing in this run's own change
(`apps/guest-communication-agent` prompt, tests, eval docs, baseline) is wrong.
**Solution:** Integrate `origin/develop` into the branch, resolve the single expected conflict in
`apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`, re-run the checks against a
local database rebuilt from develop's migrations, then push normally. No edit to `apps/web` or
`supabase/`; they arrive unchanged from develop.

State found while planning:

- Step 1 of the request is already done: the working tree is clean and commit `c0db033` already holds
  the Known gap, Cost and mustSearchRate 98.9 text plus both untracked patch plans
  (`apply-key-box-docs-baseline-numbers`, `escape-em-dash-in-baseline-numbers-patch`). No new commit
  is needed for it.
- The branch is already on `origin` (remote head `8a6753a`). A rebase would rewrite pushed commits
  and need a force push, which contradicts "push normally", and this command's rules only allow
  integrating the base branch by merge. So the plan merges `origin/develop` (same resulting tree,
  same conflict) instead of rebasing.
- `git merge-tree` predicts exactly one conflicted file: the eval docs. `prompt.ts` and
  `prompt.unit.test.ts` auto-merge. Develop does not touch `evals/baseline.json`.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` (conflict resolution only)
- The merge commit itself (everything else comes from `origin/develop` unchanged)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Confirm the pending review changes are committed

- `git status --short` must print nothing. If it shows the eval docs or the two patch plans, commit
  them with `docs(guest-communication-agent): document key-box fix result and new eval baseline cost (#109)`
  through lefthook (never `--no-verify`). Otherwise skip; `c0db033` already has them.

### Step 2: Merge the base branch

- `git fetch origin develop`, then `git merge --no-ff origin/develop`.
- Expect one conflict: `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`.

### Step 3: Resolve the eval docs conflict

- Specification list (top of file): keep all three links in issue order, no markers:
  `issue-107-adw-f7d5c54a-...dblink-vars-embedding-followups.md`,
  `issue-109-adw-c3b233ef-...fix-tenant-agent-key-box-leak.md`,
  `issue-113-adw-ecf43371-...fix-availability-guest-max-assertion.md`.
- `## Cost`: keep this branch's numbers, because `evals/baseline.json` is this branch's run
  2026-12-16T220617 (153 case runs, 326 model calls, 557 embedding calls, 101 judge calls, 0 errors,
  584,046 input and 40,917 output tokens, about USD 0.26; USD 0.25 to 0.31 per repeat-3 run). Keep
  develop's note that the embedding-call count predates the paid count, inserted after
  "557 embedding calls" as "(this run predates the paid count)", since this run also ran before the
  paid count existed on this branch. Re-wrap to the file's line width.
- Keep every other develop addition in the file and this branch's Known gap and mustSearchRate 98.9
  text. Remove all conflict markers. Write no em-dashes.
- Check `apps/guest-communication-agent/src/tenant-agent/prompt.ts` after the auto-merge: the
  other-unit rule (search the knowledge base before scoping a reply to another unit) is present, and so
  are develop's rules for a date without a year, mixed rates and the split availability/quote rule.
  `tests/tenant-agent/prompt.unit.test.ts` keeps both sides' assertions.
- Do not edit `evals/baseline.json`, do not run `yarn workspace guest-communication-agent eval`. The
  baseline not covering develop's prompt and new availability cases is tracked tech debt for the owner.
- `git add` the docs file and `git commit --no-edit` (merge commit, through lefthook).

### Step 4: Rebuild the local database from develop's migrations

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db` (local only, project
  `host-issebya`, ports 5453x). Leave it running.

### Step 5: Validate, then push normally

- Run the Validation commands below. All must pass; if a check fails in code this branch did not
  change, report it rather than editing `apps/web` or `supabase/`.
- `git push` (no force, no `--no-verify`); lefthook's pre-push runs `yarn turbo run test`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` and
   `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web`
2. `yarn prettier --check .` and `yarn knip`
3. `yarn supabase start && yarn supabase db reset && yarn supabase test db`
4. `yarn turbo run test` (unfiltered, what pre-push runs); confirm
   `apps/web/tests/integration/login.integration.test.ts` passes and is not skipped, and
   `apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts` passes.
5. `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web`;
   `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .` prints nothing; `git grep -n '^<<<<<<<\|^>>>>>>>' -- .` prints nothing.

## Patch Scope

**Lines of code to change:** about 10 (conflict resolution in one docs file); the rest is develop's code arriving by merge
**Risk level:** low
**Testing required:** full unfiltered unit/integration suite against a local database reset to develop's migrations, plus pgTAP, typecheck, lint, format, knip, build
