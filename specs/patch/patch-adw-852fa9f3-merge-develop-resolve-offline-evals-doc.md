# Patch: Merge origin/develop and resolve the offline-evals doc conflict

## Metadata

adw_id: `852fa9f3`
review_change_request: `Triage: run_defect. PR #123 gets no checks on head b9aa056 because the branch conflicts with develop (PR #116, issue #109, and the issue-113 spec landed after the branch point 6c5f466). Merge origin/develop (da9b89f) without force-pushing, resolve apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md (spec links, mustIncludeAny guidance, Cost and baseline sections from develop), re-check case counts and baseline statements against the merged code, verify, push, and confirm the check and db checks start.`

## Issue Summary

**Original Spec:** `specs/issue-112-adw-852fa9f3-sdlc_planner-availability-quote-docs-follow-up.md`
**Issue:** The PR branch conflicts with `origin/develop`, so GitHub runs no `pull_request` workflows on it. A dry-run
(`git merge-tree --write-tree HEAD origin/develop`) shows exactly one conflicted file,
`apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`, with two hunks (the spec-link list
and the `expect` authoring bullets). `docs/conditional-docs.md` and `supabase/app_docs/ical-import-schema.md`
merge cleanly (develop does not touch them). One auto-merged statement becomes false: the "Updating the
baseline on purpose" section says `evals/baseline.json` has no `availability` row, but develop's
baseline now has `"availability": 95.2`.
**Solution:** Merge `origin/develop` into the branch (a merge commit, no rebase, no force-push), resolve
both hunks keeping both sides, replace the stale "no `availability` row" paragraph, keep develop's Cost
and Known gap numbers, and re-verify the case counts (merged code: 56 cases in ten categories, 12
`availability`; develop only rewrote the `availability-too-many-guests` assertion and added no case).

## Files to Modify

Use these files to implement the patch:

- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` (conflict resolution plus the
  stale baseline paragraph)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Merge the base branch

- `git fetch origin develop`, then `git merge --no-ff origin/develop` (base branch only; the profile's
  default branch is `develop`). Expect the single conflict in
  `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`.
- Confirm with `git diff --name-only --diff-filter=U` that it is the only conflicted file, and that
  `docs/conditional-docs.md` and `supabase/app_docs/ical-import-schema.md` carry no conflict markers.

### Step 2: Resolve the spec-link hunk (after the issue-107 line)

- Keep all five links, in issue-number order, each on its own line exactly as written on its side:
  issue-95 (`issue-95-adw-85b387e2-...availability-quote-agent-tools.md`), issue-96
  (`issue-96-adw-9023b4ad-...seasonal-prices.md`), issue-109
  (`issue-109-adw-c3b233ef-...fix-tenant-agent-key-box-leak.md`), issue-112
  (`issue-112-adw-852fa9f3-...availability-quote-docs-follow-up.md`), issue-113
  (`issue-113-adw-ecf43371-...fix-availability-guest-max-assertion.md`).

### Step 3: Resolve the `expect` authoring hunk

- Keep this run's text for the `expect` bullet: `escalateQuestionIncludesAny`, `toolsCalled` (each listed
  tool called at least once), `toolsNotCalled` (none of the listed tools called), and `judge: false` ...,
  plus the sentence on the `availability` cases using `toolsCalled` / `toolsNotCalled`.
- Keep this run's `EVAL_NOW` (2026-12-16) bullet.
- Then keep develop's new bullet unchanged: "Keep `mustIncludeAny` needles specific to the fact being
  checked. A bare number such as `"2"` ... lists phrases that name the limit ("2 guests", "maximum of 2",
  "at most 2") instead."
- Remove all `<<<<<<<`, `=======`, `>>>>>>>` markers.

### Step 4: Fix the statements the merge made wrong

- In "Updating the baseline on purpose", replace the paragraph "`evals/baseline.json` has no
  `availability` row until the owner runs a full `--update-baseline`; until then `--check` skips it
  (rows missing on one side are skipped)." with a sentence saying the committed baseline now includes an
  `availability` row (95.2), so `--check` compares it like every other category.
- Keep develop's Cost section (153 case runs, 326 model calls, 557 embedding calls, 101 judge calls,
  584,046 / 40,917 tokens, about USD 0.26, USD 0.25 to 0.31 per run) and develop's Known gap section
  (must-search 98.9, gate-code 100, the key-box paragraph about issue #109) verbatim; these are the
  recorded numbers of the run that wrote the baseline, so do not rescale them to the case count.
- Keep the Overview as is: "56 cases in ten categories" and "the 12 `availability` cases" match the merged
  `evals/tenant-agent/cases/` (ambiguity 4, availability 12, golden 8, host-answer 3, injection 7,
  isolation 3, must-escalate 7, must-search 6, retrieval-filter 6). Re-count with
  `grep -c '^    id: ' apps/guest-communication-agent/evals/tenant-agent/cases/*.ts` after the merge and fix
  any number that differs. Do not touch `evals/baseline.json` or any case file.
- Introduce no em-dashes.

### Step 5: Commit, push, confirm checks

- `git add apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` and conclude the merge
  with `git commit --no-edit` (merge commit message `Merge remote-tracking branch 'origin/develop' into
chore/issue-112-adw-852fa9f3-document-availability-quote-feature`); lefthook runs, never `--no-verify`.
- `git push origin HEAD` (plain push, no force); lefthook runs `yarn turbo run test` on push.
- `gh pr view 123 --json mergeable,headRefOid` must show `MERGEABLE` and the new head;
  `gh pr checks 123` must list `check` and `db` running or passed on that head.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `git grep -n -E '^(<<<<<<<|=======|>>>>>>>)' -- apps docs supabase` - must print nothing.
- `LC_ALL=C git grep -n $'\xe2\x80\x94' -- .` - must print nothing (profile: no em-dashes).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web`
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web`
- `yarn prettier --check .` then `yarn knip`
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` (includes the eval smoke test and `validateCases`)
- `yarn turbo run build` (unfiltered: the merged change touches `supabase/` docs and root specs)
- `gh pr checks 123` - `check` and `db` start on the new head.

## Patch Scope

**Lines of code to change:** about 10 lines of markdown in one file, plus the merge commit bringing in develop's changes
**Risk level:** low
**Testing required:** standard profile checks (typecheck, lint, format, knip, unit tests, build); no paid eval run; confirm PR #123 checks run on the pushed head
