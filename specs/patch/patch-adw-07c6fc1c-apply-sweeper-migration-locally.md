# Patch: Apply the run's sweeper migration to the local Supabase before the pre-push tests

## Metadata

adw_id: `07c6fc1c`
review_change_request: `Triage run_defect: the pre-push hook ran reservation-sweeper.integration.test.ts against a local Supabase without this run's migration 20261216103148 applied, so sweep_stale_reservations was missing from the schema cache and the old reserve_reply mapped a released event to limit_reached. Apply the migration locally with db reset, then fix anything that still fails.`

## Issue Summary

**Original Spec:** `specs/issue-76-adw-07c6fc1c-sdlc_planner-fix-m2-reservation-sweeper-and-rerun.md`
**Issue:** The lefthook pre-push run (`yarn turbo run test`) executed
`apps/guest-communication-agent/tests/tenant-agent/reservation-sweeper.integration.test.ts` against a
local database that still had the pre-run schema, without
`supabase/migrations/20261216103148_reservation_sweeper_rerun_overage.sql`. Both cases failed:
`sweep_stale_reservations` did not exist, and the old `reserve_reply` returned `limit_reached` for a
released event.
**Solution:** Environment only. Rebuild the local database from `supabase/migrations/` with the
local-only commands the profile allows, then rerun the checks. Verified while planning: after
`yarn supabase db reset`, `yarn supabase test db` passes (48 files, 1029 tests, including
`reserve_reply_rerun`, `reservation_sweeper`, `reserve_reply_concurrent` and `plan_limits`),
`reservation-sweeper.integration.test.ts` passes 2/2 with `REQUIRE_LOCAL_STACK=1`, and
`yarn turbo run test` for both apps passes (web 382, agent 522). The migration and
`reservation-sweeper.ts` have no defect, so no source change is planned.

## Files to Modify

None. Only the local Docker database (`project_id = "host-issebya"`, ports 5453x) changes. If a
later step fails despite the migration being applied, the only files in scope are
`supabase/migrations/20261216103148_reservation_sweeper_rerun_overage.sql` (`reserve_reply`
released-to-reserved path near lines 60 to 120: status `reserved` and `used + 1` when the month has
room; `sweep_stale_reservations` near lines 153 to 211: one row `{released, charged}`) and
`apps/guest-communication-agent/src/tenant-agent/reservation-sweeper.ts`. Never edit another
applied migration, never weaken a test assertion.

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Apply the migration to the local database

- Confirm `supabase/signing_keys.json` exists (copy it from the main checkout if not; report it if
  missing there too).
- `yarn supabase start` (idempotent), then `yarn supabase db reset` (local only). Never `--linked`,
  `--db-url`, `db push` or `link`.

### Step 2: Confirm the database and integration layers

- `yarn supabase test db`: all files must report `ok`.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web`: the
  sweeper integration test must run (not skip) and pass.

### Step 3: Fix only if something still fails

- If a failure remains, fix the real defect in the files listed above, then repeat Step 2.
  Otherwise make no source change.

### Step 4: Leave the stack running

- Do not stop Supabase, so the lefthook pre-push `yarn turbo run test` sees the migrated schema.
  Never pass `--no-verify`.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web`
2. `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web`
3. `yarn prettier --check .` and `yarn knip`
4. `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web`
5. `yarn turbo run build`, then `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`

## Patch Scope

**Lines of code to change:** 0 (local database state only; verified while planning)
**Risk level:** low
**Testing required:** pgTAP suite, Vitest unit and integration tests for both apps against the
migrated local Supabase, plus typecheck, lint, format, knip and build.
