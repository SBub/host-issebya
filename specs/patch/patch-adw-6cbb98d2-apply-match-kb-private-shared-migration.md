# Patch: Apply the match_kb_private_shared migration to the local database before the integration tests

## Metadata

adw_id: `6cbb98d2`
review_change_request: `Triage: run_defect: the failing integration test calls match_kb with the new exclude_private_shared parameter. This run added both that call and the migration that creates the parameter (20261217173805_match_kb_private_shared.sql). The local Supabase the pre-push hook tested against was never reset after the migration was added, so its schema cache still had the old 5-argument match_kb. Apply this run's migration locally, rerun the tests, and push again through lefthook.`

## Issue Summary

**Original Spec:** `specs/issue-149-adw-6cbb98d2-sdlc_planner-unit-secrets-without-parsing.md`
**Issue:** `apps/guest-communication-agent/tests/tenant-agent/kb-search.integration.test.ts` fails in the pre-push `yarn turbo run test` because the running local Supabase predates `supabase/migrations/20261217173805_match_kb_private_shared.sql`: PostgREST only knows the old 5-argument `match_kb` and has no `match_kb_private_shared`, so the rpc calls with `exclude_private_shared` and to `match_kb_private_shared` return an error.
**Solution:** No code change expected. The code is consistent (checked): the migration drops the old `match_kb` and recreates it with `query_embedding, property_id, property_unit_id, match_count, min_similarity, exclude_private_shared boolean default true`, and creates `match_kb_private_shared(query_embedding, property_id, property_unit_id, match_count, min_similarity)`. The rpc args in `kb-search.integration.test.ts` (lines 108-125) and `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` (lines 385-392) use exactly those names. Reset the local database so the migration is applied and PostgREST reloads its schema cache, rerun the database and unit/integration tests, run the remaining checks, then push again with the lefthook pre-push hook.

## Files to Modify

None expected. Only if a test still fails after the reset (Step 3):

- `apps/guest-communication-agent/tests/tenant-agent/kb-search.integration.test.ts`
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts`
- a new migration under `supabase/migrations/` (via `yarn supabase migration new <name>`), never an edit of `20261217173805_match_kb_private_shared.sql` once applied

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Apply the migration to the local Supabase

- `yarn supabase start` (idempotent, reuses the running `host-issebya` instance on 5453x; requires `supabase/signing_keys.json`, report it if missing).
- `yarn supabase db reset` (local only, never `--linked` or `--db-url`): rebuilds from `supabase/migrations/` and `supabase/seed.sql`, applying `20261217173805_match_kb_private_shared.sql` and restarting PostgREST so its schema cache sees the new signatures.
- `yarn supabase test db`: confirm `supabase/tests/match_kb.test.sql` and `supabase/tests/match_kb_private_shared.test.sql` pass along with every other pgTAP file.

### Step 2: Rerun the agent tests against the reset stack

- `yarn turbo run test --filter=./apps/guest-communication-agent` and confirm `kb-search.integration.test.ts` runs (not skipped) and passes, including the `exclude_private_shared: true` call to `match_kb` and the `match_kb_private_shared` call.

### Step 3: Only if a test still fails, align argument names

- Make the rpc argument names in `kb-search.integration.test.ts` and `agent-db.ts` match the migration's parameter names exactly. If the SQL itself needs a change, add a new migration rather than editing the applied one, then repeat Steps 1 and 2. Never weaken a test, type or RLS policy.

### Step 4: Run the remaining profile checks and push

- Run every command in Validation below.
- Push again and let the lefthook pre-push hook run `yarn turbo run test`; never pass `--no-verify`. Leave the local Supabase running.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web`
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web`
- `yarn prettier --check .`
- `yarn knip`
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web`
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web`
- `yarn supabase start`, then `yarn supabase db reset`, then `yarn supabase test db` (local only; leave it running)

## Patch Scope

**Lines of code to change:** 0 (environment fix: local database reset); a few lines only if Step 3 is needed
**Risk level:** low
**Testing required:** pgTAP `match_kb` and `match_kb_private_shared` suites, the agent's `kb-search.integration.test.ts` against the reset local stack, and the full profile check sequence for both apps before re-pushing through lefthook.
