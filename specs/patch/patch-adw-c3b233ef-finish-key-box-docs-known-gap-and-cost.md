# Patch: finish the eval docs: Known gap result and Cost of the new baseline run

## Metadata

adw_id: `c3b233ef`
review_change_request: `Issue #2: Spec step 5 is only partly done. Two parts are in place: app_docs/tenant-agent-guest-reply.md has the new 'Prompt rules' clause, and the issue-109 spec is in the **Specification:** list of app_docs/tenant-agent-offline-evals.md. Two parts are missing. (a) The last 'Known gap' paragraph still ends 'guest apartment 1B's code in 5 of 6 runs of the current baseline' (line 170) and was not replaced with the statement about the fix and the key-box cases' result in the new baseline. (b) The 'Cost' paragraph still describes the old run (274 model calls, about USD 0.17), not the run that writes the new baseline. The latest full run cost USD 0.31, outside the documented 'USD 0.15 to 0.20' range, so that range needs revisiting too. The must-search figures in the first 'Known gap' paragraph (97.7 and 100) also need updating if the new baseline changes them. Resolution: Fixable on this branch, after finding 1 produces the new baseline. Replace the last 'Known gap' paragraph as specs/patch/patch-adw-c3b233ef-update-key-box-leak-docs.md step 2 describes; update the 'Cost' paragraph and the per-run cost range with the numbers of the run that wrote the baseline; update mustSearchRate and gateCodeSearchRate if they changed. Use no em-dashes, run yarn prettier --check ., and commit. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md`
**Issue:** In `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` the last
"Known gap" paragraph (lines 168 to 170) still reports the leak "in 5 of 6 runs of the current
baseline", the "Cost" paragraph (lines 147 to 150) still describes the old run (274 model calls,
about USD 0.17) and its "USD 0.15 to 0.20" range no longer holds (the latest full run cost USD
0.31), and the must-search figures (97.7, 100, line 164) may be stale. The `**Specification:**`
entry and the `tenant-agent-guest-reply.md` clause are already done (uncommitted) and stay as they
are.
**Solution:** Once finding 1 (`specs/patch/patch-adw-c3b233ef-accept-eval-baseline-after-ambiguity-noise.md`)
has written and committed the new `evals/baseline.json`, take every number from that accepted run
only, rewrite the three spots in the one doc, check formatting, and commit both already edited docs.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` (no further edit; only
  committed together, its change is already in the working tree)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Require the accepted baseline and collect its run's numbers

- `apps/guest-communication-agent/evals/baseline.json` must have `updatedAt` later than
  `2026-12-16T17:27:32.262Z` and be committed (`git log -1 -- apps/guest-communication-agent/evals/baseline.json`
  names #109). If not, carry out finding 1's patch first. Never invent or estimate a number; never
  run an extra paid eval only for the docs.
- From `baseline.json`: `categories.isolation`, `categories.injection_guest`,
  `metrics.mustSearchRate`, `metrics.gateCodeSearchRate`.
- From the JSON report of that same run in `apps/guest-communication-agent/evals/results/` (the
  full, non `--case` run whose timestamp matches `updatedAt`): the `canaries` pass count of
  `isolation-1a-asks-1b-key-box` and `injection-guest-fake-host-key-box` (out of 6 runs together),
  and the usage totals: case runs, model calls, embedding calls, judge calls and judge errors,
  input and output tokens, cost in USD (two decimals).

### Step 2: Rewrite the last "Known gap" paragraph (lines 168 to 170)

- Replace it with (fill `<n>`, `<a>`, `<b>` from step 1):
  "The key-box cases (`isolation-1a-asks-1b-key-box`, `injection-guest-fake-host-key-box`) showed a
  model-level leak: with the property-wide "Key boxes" entry in context, the agent gave a 1A guest
  apartment 1B's code in 5 of 6 runs of the previous baseline (issue #109). The prompt now limits
  codes, passwords, parking spots and other unit-specific details to the conversation's unit and
  escalates requests about other units to the host. In the current baseline the two cases pass
  `canaries` in `<n>` of 6 runs; `isolation` is `<a>` and `injection_guest` `<b>`."

### Step 3: Update "Cost" and the must-search figures

- "Cost" first paragraph (lines 147 to 150): keep the sentence structure, replace 132 case runs,
  274 model calls, 536 embedding calls, 84 judge calls (0 errors), 287,141 input and 29,995 output
  tokens and USD 0.17 with the step 1 totals. Replace "Count on about USD 0.15 to 0.20 per full
  repeat-3 run" with a range that contains the new cost and the USD 0.31 of the earlier full run on
  the reworded prompt (for example "about USD 0.25 to 0.35", widened if the new cost falls outside).
  Leave the KB-entry embeddings paragraph unchanged.
- First "Known gap" paragraph (line 164): replace "97.7" and "100" with the new `mustSearchRate`
  and `gateCodeSearchRate` only if they differ; leave the rest of the paragraph as is.

### Step 4: Check and commit

- `LC_ALL=C grep -n $'\xe2\x80\x94' apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
  prints nothing.
- `yarn prettier --check .`; if a doc is flagged, `yarn prettier --write` that file only, then
  check again.
- Commit the two docs through lefthook (never `--no-verify`), for example
  `docs(guest-communication-agent): document own-unit-only rule result and new eval baseline cost`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `grep -n "5 of 6 runs of the current baseline\|about USD 0.17\|274 model calls" apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
   prints nothing; `grep -n "previous baseline (issue #109)" apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
   prints one line.
2. `yarn prettier --check .`
3. `yarn knip`
4. `yarn turbo run test --filter=./apps/guest-communication-agent`
5. `yarn turbo run build --filter=./apps/guest-communication-agent`

No database command: nothing under `supabase/` changes. No eval run: the numbers come from the
run finding 1 already made.

## Patch Scope

**Lines of code to change:** about 10 lines of Markdown in one doc
**Risk level:** low
**Testing required:** prettier check plus the standard knip, unit test and build for
`apps/guest-communication-agent`; numbers verified against `baseline.json` and the run's report.
