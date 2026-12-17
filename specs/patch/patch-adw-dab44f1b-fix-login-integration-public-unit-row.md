# Patch: add has_seasonal_prices to the expected get_public_unit row in the web login integration test

## Metadata

adw_id: `dab44f1b`
review_change_request: `Issue #1: The spec's Validation Command yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent exits 1. In apps/web/tests/integration/login.integration.test.ts, 'email OTP login against local Supabase > isolates tenants and guests through the real API and session' fails with AssertionError: expected [ { ...(17) } ] to deeply equal [ { ...(16) } ]; the extra key is has_seasonal_prices: false. Migration 20261217134549_seasonal_price_follow_ups.sql added a 17th column to get_public_unit and this caller was not updated. Resolution: add has_seasonal_prices: false after has_calendar_feeds: false in the expected row, then re-run the test command against the running local stack and confirm it exits 0. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-127-adw-dab44f1b-sdlc_planner-fix-seasonal-price-follow-ups.md`
**Issue:** Step 6 of the spec widened the `get_public_unit` RPC contract with a new `has_seasonal_prices` column (migration `supabase/migrations/20261217134549_seasonal_price_follow_ups.sql`). The web integration test `apps/web/tests/integration/login.integration.test.ts` asserts the exact RPC row with `toEqual` (lines 132-151, ending at `has_calendar_feeds: false`), so it now receives 17 keys against 16 expected and fails. This makes `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` exit 1 and would fail the CI `db` job (`REQUIRE_LOCAL_STACK=1`).
**Solution:** Add `has_seasonal_prices: false,` to the expected row right after `has_calendar_feeds: false,`. The integration unit has no `price_period` rows, so `false` is the correct value. No app, migration or pgTAP change.

## Files to Modify

Use these files to implement the patch:

- `apps/web/tests/integration/login.integration.test.ts`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update the expected get_public_unit row

- In `apps/web/tests/integration/login.integration.test.ts`, inside the `expect(publicUnit.data).toEqual([...])` block of the test `isolates tenants and guests through the real API and session`, add a line `has_seasonal_prices: false,` immediately after `has_calendar_feeds: false,` (around line 150), same indentation.
- Do not loosen the assertion (keep `toEqual` on the full row); the test must keep guarding the exact public contract.

### Step 2: Confirm no other exact-row caller is stale

- `grep -rn "has_calendar_feeds" apps supabase/tests` and check that every place asserting or building the full `get_public_unit` row also carries `has_seasonal_prices` (expected: `page.tsx`, `page.unit.test.ts`, `get_public_unit.test.sql` already do; only the integration test was missing it). Change nothing else unless a further exact-row assertion is found missing the key.

### Step 3: Run the tests against the local stack

- Make sure the local stack is up and on the latest migrations: `yarn supabase start` then `yarn supabase db reset` (local only).
- Run `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` and confirm it exits 0 with the login integration test executed (not skipped).

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent`
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent`
- `yarn prettier --check .`
- `yarn knip`
- `yarn supabase start && yarn supabase db reset && REQUIRE_LOCAL_STACK=1 yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - must exit 0; `REQUIRE_LOCAL_STACK=1` proves the integration test ran instead of skipping, as in the CI `db` job.
- `yarn supabase test db` - pgTAP still green (leave the stack running).

## Patch Scope

**Lines of code to change:** 1
**Risk level:** low
**Testing required:** The web integration suite against the local Supabase (with `REQUIRE_LOCAL_STACK=1`), plus the unchanged typecheck, lint, format, knip and pgTAP checks.
