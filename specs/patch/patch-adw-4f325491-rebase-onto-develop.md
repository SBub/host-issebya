# Patch: Rebase the availability guard branch onto develop and resolve the two conflicts

## Metadata

adw_id: `4f325491`
review_change_request: `Triage run_defect: no checks ever reported because PR #156 cannot merge into develop. The branch conflicts with origin/develop in guest-reply.ts and prompt.ts, so GitHub cannot build the merge ref and ci.yml's pull_request workflow never starts. Rebase onto origin/develop (dda5e3a, merge base 0caaedb), keep both sides' changes, verify, force-push.`

## Issue Summary

**Original Spec:** `specs/issue-141-adw-4f325491-sdlc_planner-guard-unchecked-availability-claims.md`
**Issue:** PR #156 conflicts with `origin/develop` (now `dda5e3a`, merge base `0caaedb`) in
`apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` and
`apps/guest-communication-agent/src/tenant-agent/prompt.ts`. Develop gained #158 (withhold ticked
whole-property kb entries: `PRIVATE_ENTRY_LOG`, `privateTopMatch`, `SecretCheckResult.privateEntry`,
the `runTool(): Promise<string>` signature, a new sentence in the "another unit" prompt rule) and
#157 (online eval follow-ups). With a conflicting PR GitHub builds no merge ref, so CI never runs.
No code is wrong in isolation.
**Solution:** Rebase the branch's commits onto `origin/develop` (the base branch) and resolve the
conflicts so both sides survive: develop's private-entry withholding plus this branch's
availability guard, with secret-check and save-reply acting on the final (post-guard) reply. Then
run the profile's checks and force-push (with hooks, never `--no-verify`).

## Files to Modify

- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` (conflict resolution only)
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` (conflict resolution only)
- Checked, changed only if the auto-merge left them inconsistent:
  `apps/guest-communication-agent/tests/tenant-agent/guest-reply.unit.test.ts`,
  `apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts`,
  `docs/conditional-docs.md`
- Not touched: `apps/guest-communication-agent/evals/baseline.json` (regeneration deferred to #145),
  any case expectation, any test assertion.

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rebase onto the base branch

- `git fetch origin develop` and confirm `git rev-parse --short origin/develop` is `dda5e3a`
  (or later; then use the newer tip).
- `git rebase origin/develop`. The conflicting commit is `dfcab4b`
  (`fix(guest-communication-agent): guard unchecked availability claims`), the only branch commit
  touching both files; `c6d5bae`, `161bce0`, `94ee42c`, `999e2d0` should replay cleanly.

### Step 2: Resolve `guest-reply.ts` (keep both sides)

- Imports: keep the branch's `AVAILABLE_PREFIX`, `NOT_AVAILABLE_PREFIX`, `decideAvailabilityGuard`,
  `GuardDecision`, `QUOTE_HEADING`, `StayDates`, `stayDatesSchema`; keep everything develop added.
- Keep develop's `PRIVATE_ENTRY_LOG` export and `privateEntry` field on `SecretCheckResult`.
- State: keep develop's `let privateTopMatch = false;` and the branch's
  `checkedStays`, `requestedStays`, `quoted` declarations, side by side.
- `runTool`: use develop's signature `(call, stepId): Promise<string>` and develop's
  `search_knowledge_base` branch (`const outcome = await runSearchKnowledgeBase(...)`,
  `privateTopMatch ||= outcome.privateTopMatch; return outcome.text;`); keep the branch's
  `check_availability` (push to `checkedStays`) and `get_quote` (push to `requestedStays`, set
  `quoted` on `QUOTE_HEADING`) bodies.
- Keep the branch's `modelCall(stepId, toolChoice)` helper and loop, `let last`, the
  `availability-guard` steppedSpan, the `availability-guard-<i>` server-side
  `runCheckAvailability` calls, the `model-call-guard` regenerate with `toolChoice` `"none"`, the
  `holdForHost` escalate path, and `const final = last;`.
- `checkSecrets`: take develop's body (comment, `withheld = privateTopMatch || hit !== null`,
  both span attributes, `privateEntry` in the result) but call
  `findOtherUnitSecrets(final.text, sources)`, not `last.text`, so it checks the post-guard reply.
- Keep develop's split logging (`if (secretCheck.privateEntry)` -> `PRIVATE_ENTRY_LOG`,
  `if (secretCheck.unitIds.length > 0)` -> `WITHHELD_REPLY_LOG`).
- `saveReply`: keep the branch's `const hold = secretCheck.withheld || holdForHost;`, escalate when
  `hold`, `final.model` / `final.finishedAt`, `hold ? HOLDING_REPLY_TEXT : final.text`.
- Order must stay: tool loop -> availability-guard -> secret-check -> save-reply. Grep the result for
  `<<<<<<<`, `=======`, `>>>>>>>` and for any remaining `last.text` after `const final` (none allowed).

### Step 3: Resolve `prompt.ts` (keep both sides)

- In the `Rules:` list take, in order:
  - the branch's "Answer only from the facts between <facts> and </facts>, the search results and
    the host's own messages in this conversation (the ones starting with "Host:")." line;
  - the branch's "If neither the facts, the search results nor the host's messages answer the
    question, call escalate_to_host once ..." line;
  - the unchanged "Never invent prices ..." line;
  - develop's "Questions about another unit or the whole building ..." line, including its new
    final sentence "When the search results say an entry is visible only to the host, do not guess
    its content: call escalate_to_host with the guest's question.";
  - the branch's "Never state whether dates are free or taken, or the price of a dated stay, without
    calling check_availability for those exact dates in this turn; ..." line.
- Keep any other prompt text develop added untouched.

### Step 4: Check the auto-merged files, finish the rebase

- Read `guest-reply.unit.test.ts` and `prompt.unit.test.ts`: both develop's tests (private entry
  withholding, the host-only prompt sentence) and the branch's (guard check / regenerate / escalate,
  host-messages and exact-dates rules) must be present and not duplicate helper names or fake-store
  fields; a fake store used by the branch's guard tests must still satisfy develop's store shape
  (fix only by adding a missing field to the fake, never by changing an assertion or case).
- `docs/conditional-docs.md`: both develop's new entries and the branch's availability-guard entry
  sit in the `guest-communication-agent` section, no duplicates, no conflict markers.
- `git add` the resolved files and `git rebase --continue` (lefthook commit hooks run; never
  `--no-verify`). Repeat for any later commit that stops.

### Step 5: Verify mergeability and push

- `git merge-tree --write-tree HEAD origin/develop` must print only a tree id (no `CONFLICT`).
- `git push --force-with-lease origin fix/issue-141-adw-4f325491-guard-unchecked-availability-claims`
  (pre-push hook runs `yarn turbo run test`; never `--no-verify`).

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `yarn turbo run typecheck --filter=./apps/guest-communication-agent`
2. `yarn turbo run lint --filter=./apps/guest-communication-agent`
3. `yarn prettier --check .` and `yarn knip`
4. `yarn turbo run test --filter=./apps/guest-communication-agent` (the
   `availability-guard.unit.test.ts`, `guest-reply.unit.test.ts` and `prompt.unit.test.ts` suites
   must pass) then `yarn turbo run build --filter=./apps/guest-communication-agent`
5. `git merge-tree --write-tree HEAD origin/develop` reports no conflict, and
   `git diff origin/develop -- apps/guest-communication-agent/evals/baseline.json` is empty of
   changes introduced by this patch.

## Patch Scope

**Lines of code to change:** about 20 to 40 lines of conflict resolution, no new logic
**Risk level:** medium (merges two changes to the reply pipeline; the post-guard reply must be the one secret-checked and saved)
**Testing required:** the workspace's typecheck, lint, format, knip, unit tests (guard, guest-reply, prompt) and build, plus a clean `git merge-tree` against `origin/develop`
