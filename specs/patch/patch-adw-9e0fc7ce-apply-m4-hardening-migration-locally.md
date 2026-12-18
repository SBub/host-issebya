# Patch: apply the M4 follow-up hardening migration to the local Supabase before push

## Metadata

adw_id: `9e0fc7ce`
review_change_request: `Triage: run_defect: the run added supabase/migrations/20261218091552_m4_follow_up_hardening.sql (public.receive_stripe_connect_event and other new or changed RPCs) and pushed without applying it to the local Supabase, so the pre-push yarn turbo run test failed 6 agent integration tests (3 in tests/connect/stripe-connect-account.integration.test.ts, 2 in tests/bookings/booking-transfers.integration.test.ts, 1 in tests/bookings/booking-expiry.integration.test.ts). Base CI on develop is green.`

## Issue Summary

**Original Spec:** `specs/issue-200-adw-9e0fc7ce-sdlc_planner-m4-follow-up-hardening.md`
**Issue:** The local database was never rebuilt with this run's migration `supabase/migrations/20261218091552_m4_follow_up_hardening.sql`. PostgREST cannot find `public.receive_stripe_connect_event` (and the other new or recreated RPCs: `note_transfer_error`, `fail_stripe_connect_event`, `record_sweeper_failure` with its new optional argument, `outbox_payment_check_stuck_email`, the replaced `skip_transfer`, `apply_stripe_account_state`, `private.booking_check_transfer_move`), so the pre-push `yarn turbo run test` fails 6 agent integration tests and the push is rejected.
**Solution:** Rebuild the local database with `yarn supabase start` + `yarn supabase db reset` (allowed by the profile's Tests section: local Docker only, `project_id = "host-issebya"`, ports 5453x, no real data), then rerun the tests. Only if the migration fails to apply, or a test still fails on behaviour rather than a missing function, fix the new migration or the agent code to match issue #200. No test is weakened, no earlier migration is edited.

## Files to Modify

Expected: none (environment step only). Only if a check below fails:

- `supabase/migrations/20261218091552_m4_follow_up_hardening.sql` - this run's own unapplied migration; edit only if `db reset` fails on it or its SQL behaves differently from issue #200.
- `apps/guest-communication-agent/src/connect/stripe-connect-account.ts` - only if a Connect integration test still fails after the reset.
- `apps/guest-communication-agent/src/bookings/booking-transfers.ts` - only if a transfer integration test still fails after the reset.
- `apps/guest-communication-agent/src/bookings/hold-sweeper.ts` - only if the expiry integration test still fails after the reset.

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Rebuild the local database with the new migration

- Make sure `supabase/signing_keys.json` exists in the worktree (copy from the main checkout two directories up if missing; report it if absent there too). Never print its contents.
- Run `yarn supabase start` (idempotent), then `yarn supabase db reset`.
- The reset must apply every file in `supabase/migrations/` without error, ending with `20261218091552_m4_follow_up_hardening.sql`. If that file fails, fix the failing statement in that file only (for example a `drop function` signature that must match the earlier definition before `create function public.note_transfer_error` / `public.record_sweeper_failure`, or a missing re-grant after the drop-and-recreate), then rerun `yarn supabase db reset` until it is clean. Never edit an earlier migration.

### Step 2: Run the app tests against the rebuilt database

- Run `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web`.
- The 6 previously failing integration tests must pass: the 3 in `apps/guest-communication-agent/tests/connect/stripe-connect-account.integration.test.ts`, the 2 in `tests/bookings/booking-transfers.integration.test.ts` and the 1 in `tests/bookings/booking-expiry.integration.test.ts`.
- If any still fails with the functions present (wrong outcome, wrong status, wrong argument name), fix the agent code (`src/connect/stripe-connect-account.ts`, `src/bookings/booking-transfers.ts`, `src/bookings/hold-sweeper.ts`) or the new migration's SQL so it matches issue #200 and the spec; then repeat Step 1's reset if the migration changed, and this step. Never change a test's expectation to make it pass.

### Step 3: Run pgTAP on the same database state

- Without another reset, run `yarn supabase test db`. Every file must pass, including the new `stripe_connect_event_receive.test.sql`, `booking_transfer_follow_ups.test.sql`, `booking_sweeper_stuck_alert.test.sql` and the changed `unanswered_guest_messages.test.sql` (spec item 7 depends on this exact order: app tests first, pgTAP second, no reset between).

### Step 4: Rerun the commit checks and push

- Run typecheck, lint, prettier, knip, em-dash and build (see Validation). Commit any fix with the profile's conventions (`db` scope for the migration, `guest-communication-agent` for agent code, no `Co-Authored-By`).
- Push normally; the pre-push `yarn turbo run test` must pass. Never `--no-verify`. Leave the local Supabase running.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn supabase start && yarn supabase db reset` - every migration applies, the new one included.
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web`
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web`
- `yarn prettier --check .`
- `yarn knip`
- `yarn check:em-dash`
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - the 6 integration tests pass.
- `yarn supabase test db` - right after the tests, no reset in between: all pgTAP files pass.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web`

## Patch Scope

**Lines of code to change:** 0 expected (local database rebuild only); a few lines in the new migration or agent code only if a check fails after the reset.
**Risk level:** low
**Testing required:** local `db reset`, agent and web unit plus integration tests against the rebuilt local Supabase, full pgTAP suite in the stated order, then the commit and push hooks.
