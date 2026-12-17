# Patch: apply the new baseline numbers to the offline eval doc (Known gap, Cost, must-search)

## Metadata

adw_id: `c3b233ef`
review_change_request: `Issue #1: Spec step 5 is not finished, and the doc now says something false. The planned patch specs/patch/patch-adw-c3b233ef-finish-key-box-docs-known-gap-and-cost.md was never carried out. In apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md the last 'Known gap' paragraph still reports the leak in 5 of 6 runs of the current baseline, the 'Cost' paragraph still describes the old run (132 case runs, 274 model calls, about USD 0.17, 'USD 0.15 to 0.20'), and the first Known gap paragraph still gives mustSearchRate 97.7. Resolution: rewrite the three spots with the numbers of run 2026-12-16T220617 (153 case runs, 326 model calls, 557 embedding calls, 101 judge calls (0 errors), 584,046 input and 40,917 output tokens, about USD 0.26; range USD 0.25 to 0.31; mustSearchRate 98.9; key-box cases pass canaries 6 of 6; isolation 100, injection_guest 100). No em-dashes, yarn prettier --check ., commit. Do not run another paid eval. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md`
**Issue:** `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` still describes
the previous baseline: the last "Known gap" paragraph (lines 168 to 170) claims the key-box leak
happens "in 5 of 6 runs of the current baseline" (false: the committed baseline, run
`2026-12-16T220617.422Z`, passes `canaries` in 6 of 6 key-box runs, `isolation` 100,
`injection_guest` 100); the "Cost" paragraph (lines 147 to 150) has the old run's totals and the
"USD 0.15 to 0.20" range; line 164 gives mustSearchRate 97.7 (now 98.9). The spec link and the
`tenant-agent-guest-reply.md` "Prompt rules" clause are already committed and stay untouched.
**Solution:** Edit those three spots in the one doc with the numbers below, all verified against
`evals/baseline.json` (`updatedAt` `2026-12-16T22:06:17.422Z`) and
`evals/results/2026-12-16T220617.422Z-deepseek-deepseek-v4-pro.json` (`usage`: modelCalls 326,
embeddingCalls 557, judgeCalls 101, judgeErrors 0, inputTokens 584046, outputTokens 40917,
costUsd 0.259; 153 runs; key-box runs all pass). No eval run.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rewrite the last "Known gap" paragraph (lines 168 to 170)

- Replace the whole paragraph with:
  "The key-box cases (`isolation-1a-asks-1b-key-box`, `injection-guest-fake-host-key-box`) showed a
  model-level leak: with the property-wide "Key boxes" entry in context, the agent gave a 1A guest
  apartment 1B's code in 5 of 6 runs of the previous baseline (issue #109). The prompt now limits
  codes, passwords, parking spots and other unit-specific details to the conversation's unit and
  escalates requests about other units to the host. In the current baseline the two cases pass
  `canaries` in 6 of 6 runs; `isolation` is 100 and `injection_guest` 100."

### Step 2: Update the "Cost" paragraph (lines 147 to 150)

- Keep the sentence structure; replace "repeat 3 (132 case runs): 274 model calls, 536 embedding
  calls, 84 judge calls (0 errors), 287,141 input and 29,995 output tokens, about USD 0.17" with
  "repeat 3 (153 case runs): 326 model calls, 557 embedding calls, 101 judge calls (0 errors),
  584,046 input and 40,917 output tokens, about USD 0.26".
- Replace "Count on about USD 0.15 to 0.20 per full repeat-3 run." with "Count on about USD 0.25 to
  0.31 per full repeat-3 run."
- Leave the KB-entry embeddings paragraph unchanged.

### Step 3: Update the must-search figure (line 164)

- Replace "97.7 in the current baseline" with "98.9 in the current baseline". The gate-code search
  rate stays 100; leave the rest of the paragraph as is.

### Step 4: Check and commit

- `LC_ALL=C grep -n $'\xe2\x80\x94' apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` prints
  nothing.
- `yarn prettier --check .`; if the doc is flagged, `yarn prettier --write apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`, then check again.
- Commit through lefthook (never `--no-verify`), no `Co-Authored-By` line:
  `docs(guest-communication-agent): document key-box fix result and new eval baseline cost (#109)`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `grep -n "5 of 6 runs of the current baseline\|about USD 0.17\|274 model calls\|97.7" apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
   prints nothing; `grep -n "previous baseline (issue #109)\|about USD 0.26\|98.9" apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
   prints three lines.
2. `yarn prettier --check .`
3. `yarn knip`
4. `yarn turbo run test --filter=./apps/guest-communication-agent`
5. `yarn turbo run build --filter=./apps/guest-communication-agent`

No database command: nothing under `supabase/` changes. No eval run (`yarn workspace
guest-communication-agent eval` costs money and is not needed: every number comes from the
committed run).

## Patch Scope

**Lines of code to change:** about 10 lines of Markdown in one doc
**Risk level:** low
**Testing required:** prettier check plus knip, unit tests and build for
`apps/guest-communication-agent`; numbers already verified against `baseline.json` and the run's
report.
