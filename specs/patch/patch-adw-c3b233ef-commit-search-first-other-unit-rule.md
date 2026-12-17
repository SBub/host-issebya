# Patch: commit the search-first other-unit rule, its test and docs

## Metadata

adw_id: `c3b233ef`
review_change_request: `Issue #3: The search-first rewording of the rule (src/tenant-agent/prompt.ts), its updated assertions (tests/tenant-agent/prompt.unit.test.ts) and both doc edits exist only in the working tree. HEAD (6e7c74c) still has the first version of the rule ('This conversation is about the unit named in the facts...'). In report 2026-12-16T214126.133Z that version made the agent skip search_knowledge_base (key-box cases searched 0/3 and 1/3, must-search rate 16.7%; retrieval-1a-asks-1b-wifi searched 0/3). Every check above passes against the working tree, but merging the committed branch as it stands would ship the version that regresses search. Resolution: Fixable on this branch: commit the reworded prompt rule, the updated unit test and the docs (scope guest-communication-agent, through lefthook, never --no-verify) together with or before the baseline commit from finding 1, so HEAD contains the prompt version the baseline was measured on. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-109-adw-c3b233ef-sdlc_planner-fix-tenant-agent-key-box-leak.md`
**Issue:** HEAD (`6e7c74c`) still carries the first version of the other-unit rule ("This
conversation is about the unit named in the facts. ..."), which made the agent skip
`search_knowledge_base`. The fixed, search-first rewording in
`apps/guest-communication-agent/src/tenant-agent/prompt.ts`, its updated assertions in
`apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts` and the two app_docs edits
are only in the working tree. Merging the branch as committed would ship the regressing rule, and a
baseline committed on top would not match the prompt it was measured on.
**Solution:** No code change. Commit the four already-modified files as they are now, in one
commit with scope `guest-communication-agent`, through lefthook (never `--no-verify`). Make this
commit before, or together with, the `evals/baseline.json` commit from
`specs/patch/patch-adw-c3b233ef-accept-eval-baseline-after-ambiguity-noise.md`. That patch's
"do not stage the uncommitted prompt changes" note no longer applies once this commit exists.

## Files to Modify

Commit only (content already final in the working tree, no edits):

- `apps/guest-communication-agent/src/tenant-agent/prompt.ts`
- `apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts`
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Confirm the working tree holds the search-first rule

- `git diff apps/guest-communication-agent/src/tenant-agent/prompt.ts` shows the rule starting
  "Questions about another unit are questions about the property too: call search_knowledge_base
  first, also when the guest asks about another unit." and no longer containing "This conversation
  is about the unit named in the facts.".
- `git diff apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts` shows the new
  `toContain` assertions and the `not.toContain("This conversation is about the unit named in the facts.")`.
- If either is missing, stop and report it; do not rewrite the rule here.

### Step 2: Run the validation commands before committing

- Run every command under `Validation` (except the git checks). All must pass. If one fails, fix
  only the cause in these four files (for example `yarn prettier --write` on them), never by
  weakening a test or rule.

### Step 3: Commit the four files through lefthook

- Stage exactly the four files listed above
  (`git add apps/guest-communication-agent/src/tenant-agent/prompt.ts apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md`).
  Do not stage `evals/baseline.json` here unless the baseline patch has already produced an
  accepted file in this run, and do not stage the `specs/patch/` files.
- Commit with a Conventional Commits message, scope `guest-communication-agent`, for example:
  `fix(guest-communication-agent): search the knowledge base before scoping other-unit replies (#109)`
  with a body saying the other-unit rule now tells the agent to call `search_knowledge_base` first
  and to withhold other units' details only in what it says afterwards. No `Co-Authored-By`,
  "Generated with" or "Authored by" lines. No `--no-verify`; let lefthook run prettier, lint,
  typecheck and knip. If a hook fails, fix the cause and create a new commit (never amend
  `6e7c74c`).

### Step 4: Keep the commit order with the baseline

- The `evals/baseline.json` commit (patch `accept-eval-baseline-after-ambiguity-noise`) must come
  after this commit (or be the same commit), so `git log` shows the prompt change at or before the
  baseline change.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `yarn turbo run typecheck --filter=./apps/guest-communication-agent && yarn turbo run lint --filter=./apps/guest-communication-agent && yarn prettier --check . && yarn knip`
2. `yarn turbo run test --filter=./apps/guest-communication-agent` - the updated prompt test and the offline eval smoke test pass.
3. `yarn turbo run build --filter=./apps/guest-communication-agent`
4. `git show HEAD:apps/guest-communication-agent/src/tenant-agent/prompt.ts | grep -c "call search_knowledge_base first, also when the guest asks about another unit"` prints `1`, and `git show HEAD:apps/guest-communication-agent/src/tenant-agent/prompt.ts | grep -c "This conversation is about the unit named in the facts"` prints `0`.
5. `git status --short apps/guest-communication-agent/src apps/guest-communication-agent/tests apps/guest-communication-agent/app_docs` prints nothing.

## Patch Scope

**Lines of code to change:** 0 (commit of 16 insertions and 6 deletions already in the working tree)
**Risk level:** low
**Testing required:** the profile's typecheck, lint, format, knip, unit test and build for
`apps/guest-communication-agent`, plus lefthook on commit; no paid eval and no database command
(nothing under `supabase/` changes).
