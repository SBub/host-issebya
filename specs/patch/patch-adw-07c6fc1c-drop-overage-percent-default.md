# Patch: Drop the default of tenant_quota.overage_percent after the backfill

## Metadata

adw_id: `07c6fc1c`
review_change_request: `Issue #1: Spec step 3, and the Solution Statement's 'no default after the backfill', require 'alter table public.tenant_quota alter column overage_percent drop default;' after the backfill. The migration supabase/migrations/20261216103148_reservation_sweeper_rerun_overage.sql never drops it; it keeps 'default 10' with a comment saying the default 'covers the backfill and direct inserts'. Any future insert into tenant_quota that leaves out overage_percent quietly gets 10 instead of the tenant's plan value, the same 'mixed values' bug item 4 removes. Fix: drop the default right after the backfill UPDATE, reword the comment, and give the direct tenant_quota insert fixtures in supabase/tests/plan_limits.test.sql (lines 71 and 366) and supabase/tests/reserve_reply_concurrent.test.sql (line 74) an explicit overage_percent of 10. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-76-adw-07c6fc1c-sdlc_planner-fix-m2-reservation-sweeper-and-rerun.md`
**Issue:** Spec step 3 requires `alter table public.tenant_quota alter column overage_percent drop default;` after the backfill. The branch's migration keeps `default 10`, so any insert that omits `overage_percent` (future M2.4 plan-change code, a hand-written fixture) silently gets 10 instead of the tenant's plan value, reintroducing the mixed-values bug item 4 removes. Three pgTAP fixtures insert `tenant_quota` without the column and rely on that default; without it, the `plan_limits` line 71 assertion (expects `23505`, unique violation) would hit `23502` (not null) first and fail.
**Solution:** In the branch's own, not yet merged migration (only commit `5e7193e` on this branch touches `supabase/migrations/`; it is not on `develop` and has been applied only to the local stack), keep `default 10` on the `add column` (so the backfill of existing rows works under NOT NULL), drop the default right after the backfill UPDATE, and reword the comment. Add an explicit `overage_percent` of 10 (the pro plan's) to the three direct-insert fixtures. No assertion is weakened.

## Files to Modify

- `supabase/migrations/20261216103148_reservation_sweeper_rerun_overage.sql`
- `supabase/tests/plan_limits.test.sql`
- `supabase/tests/reserve_reply_concurrent.test.sql`
- `supabase/app_docs/plan-limits-cost-tracking.md` (one phrase: the column has no default)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Drop the default in the migration

- In `supabase/migrations/20261216103148_reservation_sweeper_rerun_overage.sql`, replace the comment at lines 14-15 with:
  ```sql
  -- The default exists only for the backfill of existing rows and is dropped right after it: every
  -- new row must name its overage_percent, and reserve_reply always sets it from the tenant's plan.
  ```
- Leave the `add column overage_percent integer not null default 10 check (overage_percent between 0 and 100);` statement as is.
- Right after the backfill `update public.tenant_quota q set overage_percent = p.overage_percent ... where t.id = q.tenant_id;` (ends at line 25), add:
  ```sql

  alter table public.tenant_quota alter column overage_percent drop default;
  ```
- Do not touch `20261216080914_plan_limits_cost_tracking.sql` (applied migration; its old `reserve_reply` insert is replaced by this migration's `reserve_reply`, which already passes `overage_percent`).

### Step 2: Give the pgTAP fixtures an explicit overage_percent

- `supabase/tests/plan_limits.test.sql` line 71 (duplicate-row test, expects `23505`):
  `$$insert into public.tenant_quota (tenant_id, period_start, included, overage_percent)` and `select '00000000-0000-0000-0000-00000000000a', start, 1, 10 from period$$,`
- `supabase/tests/plan_limits.test.sql` line 366 (owner A direct insert, expects `42501`):
  `$$insert into public.tenant_quota (tenant_id, period_start, included, overage_percent)` and `values ('00000000-0000-0000-0000-00000000000a', '2030-01-01', 1000, 10)$$,`
- `supabase/tests/reserve_reply_concurrent.test.sql` line 74 (setup via dblink):
  `$$insert into public.tenant_quota (tenant_id, period_start, included, overage_percent, used, warned_at)` and `values ('00000000-0000-0000-0000-0000000000c3', private.current_period_start(), 2, 10, 2, now())$$`
  (the comment above it, "the limit is 2 + ceil(0.2) = 3", stays correct with 10).
- Keep every expected error code and description unchanged.

### Step 3: Note the missing default in the database doc

- In `supabase/app_docs/plan-limits-cost-tracking.md` line 32, change `(integer 0 to 100, added by issue 76 and backfilled from each tenant's plan)` to `(integer 0 to 100, no default, added by issue 76 and backfilled from each tenant's plan)`.

### Step 4: Rebuild the local database and run the checks

- Run the Validation commands below; fix any failure without weakening a test. No em-dashes in any edited file.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .`
- `yarn turbo run build`
- `yarn supabase start && yarn supabase db reset && yarn supabase test db` - applies the edited migration from scratch and runs every pgTAP file (including `plan_limits` and `reserve_reply_concurrent`); then `docker exec supabase_db_host-issebya psql -U postgres -tAc "select column_default is null from information_schema.columns where table_schema='public' and table_name='tenant_quota' and column_name='overage_percent'"` must print `t`.
- `yarn turbo run test --filter=./apps/guest-communication-agent` - with the stack up, so the `plan-limits` and `reservation-sweeper` integration tests run (not skipped).
- `git diff --name-only origin/develop -- supabase/migrations` lists only `20261216103148_reservation_sweeper_rerun_overage.sql`, and `git diff origin/develop | grep -n $'\xe2\x80\x94'` prints nothing.

## Patch Scope

**Lines of code to change:** about 10
**Risk level:** low
**Testing required:** local `db reset` plus all pgTAP files, and the agent integration tests against the local stack.
