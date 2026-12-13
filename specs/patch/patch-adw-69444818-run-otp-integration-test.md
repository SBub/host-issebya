# Patch: Run the OTP integration test against the local Supabase

## Metadata

adw_id: `69444818`
review_change_request: `Issue #1: The end-to-end OTP integration test has never been run. yarn turbo run test --filter=./apps/web and yarn turbo run test printed 'Skipping login integration test: local Supabase is not running (yarn supabase start) or apps/web/.env.development is missing' (20 passed, 1 skipped), because apps/web/.env.development exists neither in this worktree nor in the main checkout. The local stack was running. Resolution: with the local stack up, run yarn turbo run test --filter=./apps/web with NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY exported in the shell from yarn supabase status (local, non-secret values; never written to a tracked file). Confirm the integration test runs rather than skips and passes, and fix any failure on this branch. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-8-adw-69444818-sdlc_planner-web-app-email-otp-login.md`
**Issue:** `apps/web/tests/integration/login.integration.test.ts` skipped in every review run because
no `apps/web/.env.development` exists, so the OTP login, host tenant isolation and guest
conversation isolation through the real API were never exercised.
**Solution:** Export the local, non-secret values from `yarn supabase status -o env` into the shell
(`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_MAILPIT_URL`) and run the
web tests. This was done while planning: the test ran (not skipped) and passed, 21 passed, 0
skipped, against `http://127.0.0.1:54531` with Mailpit at `http://127.0.0.1:54534`. Turbo passes the
exported `NEXT_PUBLIC_*` values through to Vitest, so no config change is needed. The only code
change is to make the skip message say how to supply the env, so a future run does not skip
silently again. Nothing is written to `.env.development` or any tracked file with a value.

Observed while running: the running local stack was started before `supabase/templates/` was added,
so each login printed "The 6-digit email template is not loaded ... Logging in through the token
hash instead." This is the designed fallback (spec step 12, Notes). The stack is shared across
worktrees (`project_id = "host-issebya"`) and this run did not start it, so it is not restarted
here; the 6-digit path runs the next time the stack starts fresh.

## Files to Modify

Use these files to implement the patch:

- `apps/web/tests/integration/login.integration.test.ts` (skip message only)

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Make the skip message actionable

- In `apps/web/tests/integration/login.integration.test.ts`, replace the `console.warn` text with:
  `"Skipping login integration test: local Supabase is not running (yarn supabase start), or NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are not set (apps/web/.env.development, or export API_URL and ANON_KEY from yarn supabase status -o env)"`.
- No other change to the test, `local-supabase.ts`, `vitest.config.ts` or `turbo.json`.

### Step 2: Run the integration test with the local env exported

- Ensure the stack is up: `yarn supabase start` (idempotent, reuses the running instance).
- In one shell, export the local values without printing them or writing them to a file:
  `eval "$(yarn supabase status -o env 2>/dev/null | grep -E '^(API_URL|ANON_KEY|MAILPIT_URL)=')"`
  then `export NEXT_PUBLIC_SUPABASE_URL="$API_URL" NEXT_PUBLIC_SUPABASE_ANON_KEY="$ANON_KEY" SUPABASE_MAILPIT_URL="$MAILPIT_URL"`.
- In the same shell run `yarn turbo run test --filter=./apps/web --force` (`--force` so a cached
  skip result is not replayed).
- Confirm the output lists `tests/integration/login.integration.test.ts (1 test)` as passed, no
  "Skipping login integration test" line, and `Tests 21 passed (21)`. If it fails, fix the cause on
  this branch (test helper, migration via a new migration file, or app code) and rerun.

## Validation

Execute every command to validate the patch is complete with zero regressions.

1. `yarn turbo run typecheck --filter=./apps/web` then `yarn turbo run lint --filter=./apps/web`
2. `yarn prettier --check .` then `yarn knip`
3. With the env exported as in Step 2: `yarn turbo run test --filter=./apps/web --force` - the
   integration test runs and passes (21 passed, 0 skipped).
4. Without the env exported: `yarn turbo run test --filter=./apps/web --force` - the integration
   test skips with the new message (20 passed, 1 skipped), as CI does.
5. `yarn turbo run build --filter=./apps/web`, then `yarn supabase start`, `yarn supabase db reset`,
   `yarn supabase test db` (local only; leave the stack running).

## Patch Scope

**Lines of code to change:** about 3 (one warning string)
**Risk level:** low
**Testing required:** the OTP integration test run with the local Supabase env exported (must run
and pass), the same suite without env (must skip cleanly), plus typecheck, lint, format, knip,
build and pgTAP.
