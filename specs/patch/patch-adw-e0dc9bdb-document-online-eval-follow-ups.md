# Patch: Document the issue-146 online eval follow-ups

## Metadata

adw_id: `e0dc9bdb`
review_change_request: `Issue #1: Spec step 6 (Documentation) is not in the diff: apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md is unchanged on this branch. Update the Specification links, the version-change paragraph (per-judge check, new log text, eval_score_judge_judge_version_idx), the once-per-run note for the sampler logs, and the FOR NO KEY UPDATE lock of set_eval_consent. No em-dashes, then re-run yarn prettier --check .`

## Issue Summary

**Original Spec:** `specs/issue-146-adw-e0dc9bdb-sdlc_planner-online-eval-follow-ups.md`
**Issue:** The feature doc `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` was not updated (spec step 6). It still describes the old any-judge version check and the old log text, does not name `eval_score_judge_judge_version_idx`, does not say the sampler's log lines print once per run, does not describe the `FOR NO KEY UPDATE` lock in `public.set_eval_consent`, and does not link the issue-146 spec.
**Solution:** Edit only that doc in four places so it matches the code on this branch (`src/online-evals/sampler.ts`, `src/online-evals/eval-db.ts`, migration `supabase/migrations/*_online_eval_judge_version_index_consent_lock.sql`). Doc-only change, no code touched.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Link the issue-146 spec

- In the `**Specification:**` list (lines 5 to 8), append a line after the issue-126 link:
  ``[`specs/issue-146-adw-e0dc9bdb-sdlc_planner-online-eval-follow-ups.md`](../../../specs/issue-146-adw-e0dc9bdb-sdlc_planner-online-eval-follow-ups.md)``

### Step 2: Rewrite the version-change paragraph (lines 43 to 47)

- Replace it with text saying: the sampler checks each judge separately (`judgesWithoutScores` in `src/online-evals/eval-db.ts`). A judge with no `eval_score` at its current version (a prompt edit, a judge model change) makes the next sampler run re-judge the replies of the last 48 hours that are in the sample, for that judge only, within the tenant and USD caps, once. A judge whose version did not change is not re-run.
- State the log line exactly as the code writes it, naming only the changed judges:
  `` `[online-evals] no eval_score for the current judge versions (<judge>=<version>, ...): this run re-judges the last 48 hours of replies for these judges, within the caps` ``
- Add: the check uses the index `eval_score_judge_judge_version_idx` (`eval_score (judge, judge_version)`), so it stays cheap as `eval_score` grows.

### Step 3: Say the sampler's log lines print once per run

- In "Caps and how they show in the logs", after the list of warnings (after line 68), add a short paragraph: the sampler's re-judge note and its two cap warnings (tenant daily cap, daily USD cap) are written inside memoized Inngest steps (`has-current-scores` and `plan`), so each prints once per run, not once per step replay. The scorer's warning is per message.

### Step 4: Describe the consent lock

- In "Consent and candidates", after the sentence about the answer trigger's `FOR SHARE` (lines 111 to 113), add: `public.set_eval_consent` locks the tenant row `FOR NO KEY UPDATE`. That still conflicts with the answer trigger's `FOR SHARE`, so a host answer and a revoke serialize, but it does not conflict with the `FOR KEY SHARE` lock that foreign key checks take, so inserts that reference the tenant (messages, `llm_call`, other tenant rows) are not blocked while consent changes.
- Use plain commas, colons or parentheses; no em-dashes anywhere.

### Step 5: Format

- Run `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` if `--check` reports it.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - the doc is formatted.
- `yarn knip` - unchanged (doc-only patch), must still pass.
- `grep -n "issue-146-adw-e0dc9bdb\|eval_score_judge_judge_version_idx\|for these judges, within the caps\|FOR NO KEY UPDATE\|once per run" apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` - prints a line for each of the five terms.
- `grep -rn $'\xe2\x80\x94' supabase/migrations supabase/tests apps/guest-communication-agent/src/online-evals apps/guest-communication-agent/tests/online-evals apps/guest-communication-agent/app_docs specs/issue-146-adw-e0dc9bdb-sdlc_planner-online-eval-follow-ups.md specs/patch/patch-adw-e0dc9bdb-document-online-eval-follow-ups.md` - must print nothing (no em-dashes).

## Patch Scope

**Lines of code to change:** about 20 lines of Markdown in one doc
**Risk level:** low
**Testing required:** formatting and content greps only; no code, schema or test changes
