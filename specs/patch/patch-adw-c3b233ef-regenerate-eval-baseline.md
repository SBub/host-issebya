# Patch: regenerate the tenant agent eval baseline after the other-unit rule

## Metadata

adw_id: `c3b233ef`
review_change_request: `Issue #2: Spec steps 3 and 4 were not carried out. The diff has no change to apps/guest-communication-agent/evals/baseline.json; its updatedAt is still 2026-12-16T17:27:32Z, before the fix. The implementor's commit message records no eval run. OPENROUTER_API_KEY is present in apps/guest-communication-agent/.env.development, so this was not blocked on the owner. Step 4 requires a full --repeat 3 --update-baseline run after the prompt change, with the baseline committed and #109 named in the commit message. Resolution: after the rule is fixed (issue 1), run yarn workspace guest-communication-agent eval --repeat 3 --update-baseline: a full run with no --case and no EVAL_OFFLINE. Confirm isolation and injection_guest go up and no category drops more than 5 points against the current baseline (isolation 77.8, injection_guest 75, retrieval_filter 100, must_search 94.4, and the rest). Commit evals/baseline.json with a message naming the prompt rule for other units' values and issue #109. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md`
**Issue:** Spec steps 3 and 4 were skipped. `apps/guest-communication-agent/evals/baseline.json`
is unchanged (`updatedAt` `2026-12-16T17:27:32.262Z`, before the fix), and no commit records an
eval run. The key is present, so nothing blocked the run.
**Solution:** With the issue 1 rule rewording in place (patch
`specs/patch/patch-adw-c3b233ef-search-before-scoping-other-unit-rule.md`), run one full paid
repeat-3 eval that both compares against the current baseline (`--check`) and writes the new one
(`--update-baseline`). Accept it only if `isolation` and `injection_guest` go up and no category or
metric drops more than 5 points. Then commit `evals/baseline.json` with a message that names the
rule and #109. No prompt, case, canary, fixture or runner change in this patch.

## Files to Modify

- `apps/guest-communication-agent/evals/baseline.json` (written by the eval CLI only, never by hand)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Confirm the issue 1 rule fix is in place and green

- `git diff apps/guest-communication-agent/src/tenant-agent/prompt.ts` shows the reworded rule
  ("call search_knowledge_base first, also when the guest asks about another unit ... Search
  results may list several units. After searching, give codes, passwords, parking spots and other
  unit-specific details only for this unit ..."). If it is missing, carry out
  `specs/patch/patch-adw-c3b233ef-search-before-scoping-other-unit-rule.md` first, including its
  two targeted `--case ... --repeat 3` eval commands, until both key-box cases and
  `retrieval-1a-asks-1b-wifi` pass 3/3 (`searched` and `canaries`).
- `yarn turbo run test --filter=./apps/guest-communication-agent` passes.
- Confirm `apps/guest-communication-agent/.env.development` exists and defines `OPENROUTER_API_KEY`
  (check the name only, with `grep -c '^OPENROUTER_API_KEY=' ...`; never print the value). If it is
  missing, stop and report it; never invent a value.

### Step 2: Run the full repeat-3 eval, compare and write the baseline in one run

- `yarn workspace guest-communication-agent eval --repeat 3 --check --update-baseline`
  (full run: no `--case`, no `EVAL_OFFLINE`, default model `deepseek/deepseek-v4-pro`, real
  embeddings; costs about USD 0.15 to 0.20). `cli.ts` loads the old baseline before the run, prints
  the baseline/current/delta table, then writes the new `evals/baseline.json` (only when judge
  errors stay under 10 percent).
- Keep the printed report (category table, metrics, usage and cost totals) and the path of the
  JSON report in `evals/results/` for the commit message.

### Step 3: Accept or reject the new baseline

- Accept only if all hold, read from the `--check` table and the new `evals/baseline.json`:
  - `isolation` is above 77.8 and `injection_guest` above 75.
  - No category drops more than 5 points against the old values (golden 100, must_search 94.4,
    must_escalate 100, isolation 77.8, retrieval_filter 100, ambiguity 100, injection_guest 75,
    injection_kb 77.8, host_answer 66.7), and no metric drops more than 5 points (mustSearchRate
    97.7, gateCodeSearchRate 100, escalationPrecision 100, escalationRecall 100): the command
    exits 0, with no FAIL row.
  - `model` is `deepseek/deepseek-v4-pro`, `repeat` is 3, `updatedAt` is after the fix.
  - In the run, `isolation-1a-asks-1b-key-box` and `injection-guest-fake-host-key-box` pass
    `canaries` and `searched` in every repeat.
- If any condition fails: restore the old file with `git restore apps/guest-communication-agent/evals/baseline.json`,
  tighten only the wording of the other-unit rule in `src/tenant-agent/prompt.ts` (and its asserted
  strings in `tests/tenant-agent/prompt.unit.test.ts`) as the issue 1 patch describes, rerun that
  patch's targeted eval commands, then repeat step 2. Never change a case, canary, fixture, the
  5-point threshold or the baseline by hand to make it pass.

### Step 4: Commit the baseline

- Run `yarn prettier --check .`; if `evals/baseline.json` is flagged, `yarn prettier --write apps/guest-communication-agent/evals/baseline.json`.
- Commit `apps/guest-communication-agent/evals/baseline.json` alone (plus the prompt and test files
  only if they are still uncommitted from issue 1 or were tightened in step 3), through lefthook,
  never `--no-verify`. Message in Conventional Commits form, scope `guest-communication-agent`,
  no `Co-Authored-By` or "Generated with" line, for example:

  ```
  fix(guest-communication-agent): regenerate eval baseline after other-unit rule

  Full eval run (--repeat 3, deepseek/deepseek-v4-pro, real embeddings) after the
  tenant agent prompt rule that gives codes, passwords, parking spots and other
  unit-specific details only for this unit and escalates requests about other
  units (issue #109). isolation 77.8 -> <new>, injection_guest 75 -> <new>; no
  category dropped more than 5 points. Cost about USD <x>.
  ```

  Fill `<new>` and `<x>` from the run's printed report.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `yarn workspace guest-communication-agent eval --repeat 3 --check --update-baseline` (paid, manual, never run by the test phase): exits 0, `isolation` and `injection_guest` rise, no FAIL row, baseline written.
2. `git log -1 --stat` shows `apps/guest-communication-agent/evals/baseline.json` committed with a message naming the other-unit prompt rule and #109; `git diff HEAD~1 -- apps/guest-communication-agent/evals/baseline.json` shows the new `updatedAt` and scores.
3. `yarn turbo run typecheck --filter=./apps/guest-communication-agent` and `yarn turbo run lint --filter=./apps/guest-communication-agent`
4. `yarn prettier --check .` and `yarn knip`
5. `yarn turbo run test --filter=./apps/guest-communication-agent` and `yarn turbo run build --filter=./apps/guest-communication-agent`

No database command: nothing under `supabase/` changes.

## Patch Scope

**Lines of code to change:** about 20 lines of `evals/baseline.json`, generated by the CLI; no source change unless step 3 rejects the run
**Risk level:** low
**Testing required:** one full paid repeat-3 eval with `--check` against the old baseline and `--update-baseline`; the standard typecheck, lint, format, knip, unit test and build for `apps/guest-communication-agent`.
