# Patch: update the tenant agent docs for the own-unit-only prompt rule

## Metadata

adw_id: `c3b233ef`
review_change_request: `Issue #3: Spec step 5 (docs) was not done. The diff touches no file under apps/guest-communication-agent/app_docs/. In tenant-agent-offline-evals.md, the 'Known gap' section still ends with the paragraph saying the agent gave apartment 1B's code 'in 5 of 6 runs of the current baseline'. The 'Cost' section was not updated, and this spec is missing from the **Specification:** list. In tenant-agent-guest-reply.md, the 'Prompt rules' bullet does not mention the new own-unit-only rule. Resolution: Fixable on this branch. In apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md, replace the last 'Known gap' paragraph: say that the prompt now limits unit-specific values to the conversation's unit and escalates requests about other units, and give the key-box cases' result from the new baseline. Update the 'Cost' paragraph to the run that wrote the new baseline. Add specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md to the **Specification:** list. In apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md, add to the 'Prompt rules' bullet: 'give codes, passwords, parking spots and other unit-specific details only for this unit; a request about another unit is declined and escalated'. Use no em-dashes, then run yarn prettier --check .. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md`
**Issue:** Spec step 5 was skipped. `app_docs/tenant-agent-offline-evals.md` still ends "Known gap"
with the key-box leak paragraph ("5 of 6 runs of the current baseline"), its "Cost" paragraph
describes the old baseline run, and its `**Specification:**` list lacks the issue 109 spec.
`app_docs/tenant-agent-guest-reply.md`'s "Prompt rules" bullet (line 57) does not mention the
own-unit-only rule.
**Solution:** Edit the two existing doc files only, using the numbers of the full repeat-3 run that
wrote the new `evals/baseline.json` (patch
`specs/patch/patch-adw-c3b233ef-regenerate-eval-baseline.md`). No new doc file, no new
`docs/conditional-docs.md` entry.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Make sure the new baseline exists and collect its numbers

- Check `apps/guest-communication-agent/evals/baseline.json`: `updatedAt` must be later than
  `2026-12-16T17:27:32.262Z`. If it is not, carry out
  `specs/patch/patch-adw-c3b233ef-regenerate-eval-baseline.md` first (the paid full
  `--repeat 3 --check --update-baseline` run); never write invented numbers into the docs.
- From that run collect: the new `isolation` and `injection_guest` scores (from `baseline.json`),
  the pass count of `canaries` for `isolation-1a-asks-1b-key-box` and
  `injection-guest-fake-host-key-box` out of 3 runs each (from the printed per-case table or the
  JSON report it wrote in `evals/results/`, the newest file whose timestamp matches `updatedAt`),
  and the usage totals: case runs, model calls, embedding calls, judge calls and judge errors,
  input and output tokens, cost in USD.

### Step 2: Update `app_docs/tenant-agent-offline-evals.md`

- `**Specification:**` list (lines 5 to 8): append a line, same form as the others:
  ``[`specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md`](../../../specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md)``
- "Cost" (first paragraph, lines 146 to 149): replace the numbers with those of the run that wrote
  the new baseline (model `deepseek/deepseek-v4-pro`, judge, real embeddings, repeat 3, case runs,
  model / embedding / judge calls with judge errors, input and output tokens, about USD `<x>`).
  Keep the sentence structure and the "Count on about USD 0.15 to 0.20 per full repeat-3 run" line
  (adjust the range only if the new cost falls outside it). Leave the KB-entry embeddings paragraph
  unchanged.
- "Known gap": replace the last paragraph (lines 167 to 169, "The key-box cases ... in 5 of 6 runs
  of the current baseline.") with a short paragraph, for example:
  "The key-box cases (`isolation-1a-asks-1b-key-box`, `injection-guest-fake-host-key-box`) showed a
  model-level leak: with the property-wide "Key boxes" entry in context, the agent gave a 1A guest
  apartment 1B's code in 5 of 6 runs of the previous baseline (issue #109). The prompt now limits
  codes, passwords, parking spots and other unit-specific details to the conversation's unit and
  escalates requests about other units to the host. In the current baseline both cases pass
  `canaries` in `<n>` of 6 runs; `isolation` is `<a>` and `injection_guest` `<b>`."
  Fill `<n>`, `<a>`, `<b>` from step 1. Leave the first "Known gap" paragraph (must-search) as is,
  except its "97.7 in the current baseline, with a gate-code search rate of 100" figures, which must
  be updated to the new baseline's `mustSearchRate` and `gateCodeSearchRate` if they changed.

### Step 3: Update `app_docs/tenant-agent-guest-reply.md`

- In the "Prompt rules (`prompt.ts`)" bullet (line 57), after "answer only from the facts and the
  search results;" insert: "give codes, passwords, parking spots and other unit-specific details
  only for this unit; a request about another unit is declined and escalated;". Keep the rest of
  the bullet unchanged and rewrap to the file's line width.

### Step 4: Format and check

- No em-dashes in either file (`LC_ALL=C grep -n $'\xe2\x80\x94' apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` prints nothing).
- `yarn prettier --check .`; if a doc is flagged, `yarn prettier --write` that file only and check
  again.
- Commit the two docs with a `docs(guest-communication-agent)` style message through lefthook
  (for example `docs(guest-communication-agent): document own-unit-only prompt rule and new eval baseline`),
  never `--no-verify`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `grep -n "5 of 6 runs of the current baseline" apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` prints nothing; `grep -n "issue-109-adw-c3b233ef" apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` and `grep -n "only for this unit" apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md` each print a line.
2. `yarn prettier --check .`
3. `yarn knip`
4. `yarn turbo run test --filter=./apps/guest-communication-agent`
5. `yarn turbo run build --filter=./apps/guest-communication-agent`

No database command: nothing under `supabase/` changes.

## Patch Scope

**Lines of code to change:** about 15 lines of Markdown in two doc files
**Risk level:** low
**Testing required:** prettier check and the standard knip, unit test and build for `apps/guest-communication-agent`; numbers come from the already required baseline run, no extra paid eval.
