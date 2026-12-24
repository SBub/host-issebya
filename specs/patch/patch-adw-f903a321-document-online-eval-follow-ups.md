# Patch: document the online eval follow-up fixes (spec step 11)

## Metadata

adw_id: `f903a321`
review_change_request: `Issue #1: Spec step 11 (Documentation) is not in the diff. apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md is unchanged and still points at the removed CURRENT_JUDGE_VERSIONS export and the prompt-only judge version. The Caps, Consent and candidates, and Tests notes step 11 requires are missing. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-106-adw-f903a321-sdlc_planner-online-eval-cost-consent-index-fixes.md`
**Issue:** The feature doc `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`
was not updated. Lines 35-38 say the judge version is a hash of the prompt only and name
`CURRENT_JUDGE_VERSIONS`, which this branch replaced with `currentJudgeVersions(model)`. The doc also
lacks the paid-but-unparseable judge cost note, the `llm_call_eval_judge_started_at_idx` index,
the `public.set_eval_consent` behaviour, the consent-now filter of the export, and the two new
test files.
**Solution:** Edit only that doc, in four places, to describe what the branch's code and migration
(`supabase/migrations/20261216235903_online_eval_follow_ups.sql`) already do.
`supabase/app_docs/plan-limits-cost-tracking.md` lists no `llm_call` indexes and stays unchanged.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: "The two judges": judge version covers prompt and model

- Replace the paragraph at lines 35-38 with: each judge version is the first 12 hex characters of
  a sha256 of its prompt text and the judge model (`judgeVersion(prompt, model)` in
  `src/judges/version.ts`, `currentJudgeVersions(model)` in `src/online-evals/versions.ts`).
  Editing a prompt or changing `ONLINE_EVAL_JUDGE_MODEL` makes a new version. A new version scores
  the same replies again (UNIQUE `message_id, judge, judge_version`), and the report counts only
  the current versions, those of the configured model.

### Step 2: "Caps and how they show in the logs": unparseable cost and index

- After the USD cap bullet (or after the log list), add: a paid judge response that fails to parse
  still records its tokens and cost on the error `llm_call` row, so retries count toward the USD
  cap.
- Add: the budget query `eval_budget_today` uses the partial index
  `llm_call_eval_judge_started_at_idx` (`llm_call (started_at)` where purpose is `eval_judge`).

### Step 3: "Consent and candidates": set_eval_consent and export filter

- After the `eval:consent` code block, add: `eval:consent` calls `public.set_eval_consent`
  (service role only). `--off` turns consent off and deletes all the tenant's `eval_candidate` rows
  in one transaction.
- After the `eval:export-candidates` paragraph, add: the export only returns candidates of tenants
  whose consent is on now; a tenant that revoked consent exports nothing.

### Step 4: "Tests": add the new files

- Add a bullet `tests/online-evals/judge-call.unit.test.ts`: a paid response that fails to parse
  still records tokens and cost on the error `llm_call` row.
- Add `set_eval_consent.test.sql` to the pgTAP bullet (`supabase/tests/set_eval_consent.test.sql`:
  revoking consent deletes the candidates, only the service role may call it).
- No em-dashes anywhere; use colons, commas or parentheses.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `yarn prettier --check .` (if it fails, `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` and check again)
2. `grep -n "CURRENT_JUDGE_VERSIONS" apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` returns nothing
3. `grep -n $'\xe2\x80\x94' apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` returns nothing
4. `grep -nE "currentJudgeVersions|llm_call_eval_judge_started_at_idx|set_eval_consent|judge-call.unit.test.ts" apps/guest-communication-agent/app_docs/tenant-agent-online-evals.md` shows each term

## Patch Scope

**Lines of code to change:** about 20 lines of Markdown
**Risk level:** low
**Testing required:** formatting check and greps only; no code changes.
