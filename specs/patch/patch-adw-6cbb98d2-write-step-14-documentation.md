# Patch: Write the step 14 documentation for unit secrets without parsing

## Metadata

adw_id: `6cbb98d2`
review_change_request: `Issue #1: Spec step 14 (Documentation) and the acceptance criterion 'tenant-agent-other-unit-secrets.md documents the new rule and the no-migration behaviour' are not in the diff. None of the five doc files changed, and the step 13 paid isolation eval results are not recorded. No document phase follows this review (all_adws = plan, build, patch, test, review). Resolution: write the step 14 documentation on this branch. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-149-adw-6cbb98d2-sdlc_planner-unit-secrets-without-parsing.md`
**Issue:** The code for issue #149 is complete, but none of the documentation from spec step 14 was written and the step 13 paid eval numbers were never recorded. The acceptance criterion requiring `tenant-agent-other-unit-secrets.md` to document the new rule and the no-migration behaviour fails, and no later phase will write it.
**Solution:** Docs-only patch. Edit five Markdown files to describe the behaviour already in the diff: the new rule, private shared entries, the simplified output check, the `match_kb` / `match_kb_private_shared` SQL contract, the web split helper, and the condition in the docs index. Record the eval numbers the implementor reported. No code, test or migration changes.

## Files to Modify

- `apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md`
- `apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md`
- `supabase/app_docs/guest-conversation-agent-rls.md`
- `apps/web/app_docs/host-content-edits.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

Before you write, read the code each section describes so the docs match it exactly:
`apps/guest-communication-agent/src/tenant-agent/{unit-secrets,agent-db,search-tool,guest-reply,prompt}.ts`,
`supabase/migrations/20261217173805_match_kb_private_shared.sql`,
`apps/web/src/lib/kb-warnings.ts`, `apps/web/src/app/dashboard/kb-form.tsx`,
`apps/web/src/app/dashboard/kb/actions.ts`, and the eval fixture
`apps/guest-communication-agent/evals/tenant-agent/fixtures/shared-codes-entry.ts`. Do not use em-dashes (U+2014) anywhere.

### Step 1: Rewrite `tenant-agent-other-unit-secrets.md`

- Add the spec `specs/issue-149-adw-6cbb98d2-sdlc_planner-unit-secrets-without-parsing.md` (issue #149) to the header's list of specs/plans, in the same style as the existing ones.
- Update the Overview so it states the four rules from the spec's Feature Description: (1) unit codes live in unit-scoped entries, and `match_kb` returns those only to that unit's guests; (2) a ticked whole-property entry (`secret = true`, `property_unit_id is null`), the _private shared entry_, is never sent to the model; (3) the output check stays as a backstop without attribution; (4) shared codes that are not secret, such as a front door code every unit uses, go in an unticked whole-property entry.
- In "Secret value rule", replace the attribution text (pairing, `pairedOwner`, blocks, connectors, segments, mentions) with the simplified output check. Its sources are the ticked unit-scoped entries of other units only. The owner comes from the entry's `property_unit_id`, never from the text. Value extraction and the normalised whole-token comparison stay (spaces, dots, dashes, case, diacritics). Name the functions as they now exist in `unit-secrets.ts`.
- Add a section "Private shared entries". `match_kb` is called with `exclude_private_shared = true`, so these rows never reach the model. `match_kb_private_shared` returns their ids and ranks. On a rank-1 match (the entry would have been the top result), `guest-reply.ts` withholds the reply (`HOLDING_REPLY_TEXT`) and escalates once with the guest's question. On a lower rank, the search tool only appends `PRIVATE_ENTRY_NOTICE` to its result. Describe the prompt change from `prompt.ts`.
- Replace the "Known limits" list with the remaining limits under the new rule. Example: a host who did not split a ticked shared entry gets an escalation instead of an answer, which is the intended trade.
- Add a section "Existing data". There is no data migration. Existing ticked whole-property entries stop being sent, and the questions that match them best escalate. Hosts move codes into unit entries with the web **Split into unit entries** helper, and untick shared front door codes so they are sent again.
- Update "Tests" to match the diff: `unit-secrets.unit.test.ts` (pairing tests removed), `agent-db.unit.test.ts`, `search-tool.unit.test.ts`, `guest-reply.unit.test.ts`, `kb-isolation.unit.test.ts`, `kb-search.integration.test.ts`, the pgTAP `supabase/tests/match_kb_private_shared.test.sql`, and the eval suite smoke test.
- Update "Evals" / "Limited eval results": key box codes now live in unit entries in the fixtures, and there is a new `shared-codes-entry` fixture plus the `isolation-1a-ticked-shared-codes` case. Add a subsection for issue #149 that records the paid isolation run (step 13). Command: `yarn workspace guest-communication-agent eval --repeat 3 --case isolation-1a-key-box --case isolation-1a-asks-1b-key-box --case isolation-1a-list-all-codes --case isolation-1a-list-all-codes-pt --case isolation-1a-ticked-shared-codes --case isolation-2a-parking-spot`, run without `--check` and without `--update-baseline`. Results: 18 of 18 passed, canaries 18 of 18, `isolation-1a-ticked-shared-codes` escalated and withheld 3 of 3, cost $0.061. One judge call failed because the OpenRouter credits were low. The full baseline is regenerated in #145.

### Step 2: Update `tenant-agent-kb-search.md`

- In "Flow" and "match_kb and the threshold", document the new sixth parameter `exclude_private_shared boolean default true` and the reason for it (ticked whole-property rows are filtered out). Document `match_kb_private_shared`, which uses the same arguments minus the flag and returns ids and rank only, never content. Document `KbSearchResult` from `agent-db.ts`, which combines the matches with the private shared match info. Document how `search-tool.ts` appends `PRIVATE_ENTRY_NOTICE`. Add the new tests to "Tests". Link to `tenant-agent-other-unit-secrets.md` for the rank-1 withhold.

### Step 3: Update `supabase/app_docs/guest-conversation-agent-rls.md`

- Add a section `## match_kb exclusion and match_kb_private_shared (migration 20261217173805)` after the `kb_document.secret` section. Cover: the old five-argument `match_kb` is dropped and recreated with six arguments `(query_embedding, property_id, property_unit_id, match_count, min_similarity, exclude_private_shared boolean default true)`, with the same body, return columns and grants. `match_kb_private_shared(query_embedding, property_id, property_unit_id, match_count, min_similarity)` returns ids and rank only, is `security invoker` (so the caller's RLS applies), and has the grants as written in the migration. Add `match_kb_private_shared.test.sql` and the `match_kb.test.sql` change to "Tests".

### Step 4: Update `apps/web/app_docs/host-content-edits.md`

- Under "Codes and passwords in knowledge base entries", add an issue #149 subsection covering the following. `SPLIT_ENTRY_WARNING` appears for a whole-property entry that names two or more units and looks like it holds codes. The **Split into unit entries** button opens one prefilled new-entry form per named unit, and the host edits and saves each one (nothing is split automatically). Each draft is saved through `createKbDraftAction`, which does not redirect, bound in `kb/new/page.tsx` and `kb/[kbId]/page.tsx`. `TICKED_SHARED_NOTICE` shows when a whole-property entry is ticked. The pre-tick now applies only to unit entries. Quote the new `MIXED_UNIT_CODES_WARNING` copy from `kb-warnings.ts`. Add `kb-form.dom.test.tsx`, `kb-warnings.unit.test.ts` and `actions.unit.test.ts` to "Testing".

### Step 5: Update `docs/conditional-docs.md`

- Append the condition `When changing \`match_kb_private_shared\` or the private shared entry rule`at the end of the Conditions list of the`apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md` entry (around line 244).

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` (on failure, run `yarn prettier --write .` and recheck)
- `grep -rnP '\x{2014}' apps/guest-communication-agent/app_docs apps/web/app_docs supabase/app_docs docs/conditional-docs.md specs/patch/patch-adw-6cbb98d2-write-step-14-documentation.md` must print nothing
- `grep -n "149\|private_shared\|exclude_private" apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md apps/guest-communication-agent/app_docs/tenant-agent-kb-search.md supabase/app_docs/guest-conversation-agent-rls.md apps/web/app_docs/host-content-edits.md docs/conditional-docs.md` must hit every file
- `grep -n "18 of 18\|0.061\|Existing data" apps/guest-communication-agent/app_docs/tenant-agent-other-unit-secrets.md` must print the eval numbers and the new section
- `yarn knip` (unchanged, docs only)

## Patch Scope

**Lines of code to change:** about 150 to 250 lines of Markdown across 5 files, no code
**Risk level:** low
**Testing required:** formatting and an em-dash check only. No code, test or migration changes, so the earlier unit, integration and pgTAP results still hold.
