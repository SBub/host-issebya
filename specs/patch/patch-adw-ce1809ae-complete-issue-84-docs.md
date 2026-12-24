# Patch: Complete the four issue 84 documentation updates

## Metadata

adw_id: `ce1809ae`
review_change_request: `Issue #1: Four documentation updates the spec requires are not in the diff: packages/dev-stack/app_docs/one-command-local-dev.md (step order, migration failure hint, running services separately), apps/web/app_docs/host-inbox.md (Dismiss redirect rethrown with unstable_rethrow), apps/web/app_docs/integration-test-fixture.md (userIdsByEmail and track-by-email rule), supabase/app_docs/plan-limits-cost-tracking.md (sweeper charges only an AI reply, migration 20261216122917, new pgTAP file). Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-84-adw-ce1809ae-sdlc_planner-bundle-review-followup-fixes.md`
**Issue:** Steps 4 and 5 and the Relevant Files section of the spec require four feature doc
updates, but `git diff origin/develop --stat` touches none of them. `one-command-local-dev.md`
still describes the old order (migrations before the signing key check) and never mentions the
migration hint or `yarn dev:inngest`; `host-inbox.md` has no `unstable_rethrow` line;
`integration-test-fixture.md` lacks `userIdsByEmail`; `plan-limits-cost-tracking.md` lines 97-100
still say the sweeper charges "when the guest message has an assistant reply" and cite only
migration `20261216103148`, which is wrong after `20261216122917_sweeper_charges_ai_reply_only.sql`.
**Solution:** Docs-only edits to those four files, matching the code already on this branch
(`packages/dev-stack/src/preflight.ts` `MIGRATION_FAILED_HINT` and `supabaseSteps`, root
`dev:inngest` script, `packages/dev-stack/README.md`, `inbox-live-refresh.tsx` `unstable_rethrow`,
`fixture-tenant.ts` `userIdsByEmail`, the new migration and pgTAP file). No code changes. No
em-dashes (use colons, commas or parentheses).

## Files to Modify

Use these files to implement the patch:

- `packages/dev-stack/app_docs/one-command-local-dev.md`
- `apps/web/app_docs/host-inbox.md`
- `apps/web/app_docs/integration-test-fixture.md`
- `supabase/app_docs/plan-limits-cost-tracking.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Update `packages/dev-stack/app_docs/one-command-local-dev.md`

- Add `- specs/issue-84-adw-ce1809ae-sdlc_planner-bundle-review-followup-fixes.md` to the
  **Specifications** list.
- In "How it works", rewrite the `src/main.ts` bullet to the new order: static preflight, then
  Supabase `status`, `start` only if it is not running, then the check that the running stack's
  JWKS publishes the agent key's `kid`, and only then `migration up --local` for pending
  migrations (never a reset), so nothing is applied to a stack started with another key; then the
  services. Supabase is never stopped on exit. Mention that the order comes from
  `supabaseSteps(alreadyRunning)` in `src/preflight.ts`.
- Add to the `src/preflight.ts` bullet (or a new bullet under "How it works"): when
  `migration up --local` fails, `main.ts` logs `MIGRATION_FAILED_HINT`. It warns first that the
  local database is shared with ADW runs (worktrees under `trees/`) and a migration from an
  unmerged branch an ADW run applied is a typical cause; check that no ADW run is active before
  `yarn supabase db reset`, because a reset wipes the database that run is using. Say why: the
  hint names commands only, and `yarn dev` never runs the reset itself.
- Add a `## Running services separately` section after "How to Use": when a test step needs to
  stop one service alone (for example only Inngest), skip `yarn dev` and, after
  `yarn supabase start`, run each in its own terminal: `yarn dev:web` (needs `INNGEST_DEV=1` in
  `apps/web/.env.development`), `yarn dev:agent`, `yarn dev:inngest` (Inngest Dev Server,
  http://localhost:8288). Ctrl+C in one terminal stops only that service; these commands skip the
  preflight and the migrations; `yarn dev` still stops everything when one service exits.
- In "Testing", add that the unit tests also cover `MIGRATION_FAILED_HINT` and `supabaseSteps`.
- In "Notes", extend the ADW line: ADW never runs `yarn dev`, `yarn dev:web`, `yarn dev:agent` or
  `yarn dev:inngest`.

### Step 2: Update `apps/web/app_docs/host-inbox.md`

- In the Inbox section, right after the bullet "A failed Dismiss keeps the card open with the
  error line ..." (around line 64), add one bullet: a redirect thrown by the Dismiss action (an
  expired session) is not a failure: the catch in `inbox-live-refresh.tsx` rethrows it with
  `unstable_rethrow` (`next/navigation`), so the host goes to login instead of seeing the error
  line. Covered by `inbox-live-refresh.dom.test.tsx`.

### Step 3: Update `apps/web/app_docs/integration-test-fixture.md`

- In "What it is", after the `trackUser(client)` bullet, add a bullet for
  `userIdsByEmail(service, emails)`: the ids of the users with these emails (case-insensitive,
  paged through `auth.admin.listUsers`), for cleanup. The user exists from `signInWithOtp` on, so
  a test records the email before it logs in and resolves the ids in `afterAll`, even when the
  mail read or the code check failed; `deleteFixture` still refuses the seeded ids.
- In "Adding an integration test that writes guest data", change step 3: record the email of
  every user the test signs up before calling `loginWithOtp` (push it to a list), and in
  `afterAll` resolve them with `userIdsByEmail(service, emails)`; `trackUser(client)` alone leaks
  the user when login fails after the OTP was sent. Adjust step 4 to pass those ids (plus
  `fixture.host.userId`) to `deleteFixture`.

### Step 4: Update `supabase/app_docs/plan-limits-cost-tracking.md`

- Under "Stale reservations", change the migration line to cite both
  `supabase/migrations/20261216103148_reservation_sweeper_rerun_overage.sql` (issue #76) and
  `supabase/migrations/20261216122917_sweeper_charges_ai_reply_only.sql` (issue #84).
- Fix the `sweep_stale_reservations` bullet (lines 97-100): `charged` only when the guest message
  has an assistant reply that is not marked `fallback` in `message_turn.turn_messages` (an AI
  reply); a limit, fallback or holding reply does not count, so such an event is `released` and
  `used - 1` on the event's own month. Add one sentence: a released event re-reserved by a rerun
  whose message holds only the limit reply is therefore given back by the next sweep, never
  charged.
- In "Tests", add `supabase/tests/reservation_sweeper_ai_reply_only.test.sql` to the pgTAP list
  next to `supabase/tests/reservation_sweeper.test.sql`.

### Step 5: Format and em-dash check

- Run `yarn prettier --write` on the four files, then the validation below.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - the four docs are formatted.
- `yarn knip` - no dead code regression (docs only, should be unchanged).
- `git diff origin/develop --stat -- packages/dev-stack/app_docs/one-command-local-dev.md apps/web/app_docs/host-inbox.md apps/web/app_docs/integration-test-fixture.md supabase/app_docs/plan-limits-cost-tracking.md` - all four files listed.
- `grep -n "unstable_rethrow" apps/web/app_docs/host-inbox.md && grep -n "userIdsByEmail" apps/web/app_docs/integration-test-fixture.md && grep -n "dev:inngest\|MIGRATION_FAILED_HINT" packages/dev-stack/app_docs/one-command-local-dev.md && grep -n "20261216122917\|reservation_sweeper_ai_reply_only" supabase/app_docs/plan-limits-cost-tracking.md` - every term found.
- `git diff origin/develop | perl -CSD -ne 'print if /\x{2014}/'` - prints nothing (no em-dashes).

## Patch Scope

**Lines of code to change:** ~45 lines of Markdown across 4 docs, no code
**Risk level:** low
**Testing required:** Prettier check, knip, grep for the required terms, em-dash check; no code
or test changes, so no unit, integration or pgTAP rerun is needed.
