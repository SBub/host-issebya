# Bug: Review follow-ups: yarn dev hints and dev:inngest, Dismiss redirect rethrow, test user cleanup, sweeper charges only AI replies

## Metadata

issue_number: `84`
adw_id: `ce1809ae`
issue_json: `{"number":84,"title":"Follow-ups: yarn dev hints and dev:inngest, Dismiss redirect rethrow, test user cleanup, re-reserve charge check","body":"Follow-ups from the code review of PRs #77 (#47), #78 (#73) and #81 (#76). All small; bundle them in one PR. (1) yarn dev: migration failure hint must warn about active ADW runs before suggesting db reset; move the running-stack signing key check before the migration step; add yarn dev:inngest. (2) Inbox Dismiss catch must call unstable_rethrow so a redirect (expired session) is not shown as the dismiss error; DOM test. (3) apps/web integration tests: track the user by email right after signInWithOtp so a failed code check leaves no user behind. (4) In a NEW migration, the sweeper's answered check counts only real AI replies (not the limit or fallback reply); pgTAP for re-reserve of a released event and for sweeping a reservation whose only reply is the limit message. Acceptance: yarn test, pgTAP and lint pass; no em-dashes; no edits to applied migrations."}`

## Bug Description

Four small defects found in the review of PRs #77, #78 and #81, bundled into one fix.

1. **`yarn dev` (packages/dev-stack)**
   - When `yarn supabase migration up --local` fails, `src/main.ts` prints a hint that points at
     `yarn supabase db reset`. The local database is shared with ADW runs (worktrees under
     `trees/`), and a migration from an unmerged branch that an ADW run applied is a typical cause
     of this exact failure. Following the hint wipes the database that run is using. Expected: the
     hint first tells the developer to check that no ADW run is active, because a reset wipes the
     database that run uses.
   - The check that the running stack publishes the agent key's `kid` (JWKS) runs after the
     migrations. Issue #47 asked for it before anything else when the stack is already running.
     Actual: a stack started with another signing key first gets migrations applied, then fails.
     Expected: the `kid` check runs right after `status`/`start`, before `migration up --local`.
   - `src/supervisor.ts` stops every service when one exits, so there is no way to stop only the
     Inngest Dev Server (manual test steps 9, 16 and E5 need that). There is `yarn dev:web` and
     `yarn dev:agent` but no command for Inngest alone. Expected: `yarn dev:inngest` runs
     `inngest dev -u http://localhost:3005/api/inngest` in `apps/guest-communication-agent`, and
     the three separate commands are documented.
2. **Inbox Dismiss (apps/web)**: the `catch` around `dismissQuestionAction` in
   `src/app/dashboard/inbox/inbox-live-refresh.tsx` swallows every error, including Next's redirect
   error (`NEXT_REDIRECT`). With an expired session the host sees "Could not dismiss the question.
   Try again." instead of being sent to login. Expected: the redirect propagates; only real
   failures show the dismiss error.
3. **Test user cleanup (apps/web integration tests)**: `trackUser(client)` runs only after
   `loginWithOtp` returns. `loginWithOtp` calls `signInWithOtp` (which creates the auth user)
   before it reads the mail and verifies the code; when the mail read or `verifyOtp` throws, the
   user is never tracked and `afterAll` leaves it in `auth.users`. Expected: the user is tracked by
   email before `loginWithOtp` runs and deleted in `afterAll` whatever happened.
4. **Sweeper charges a non-AI reply (supabase)**: `sweep_stale_reservations` (migration
   `20261216103148_reservation_sweeper_rerun_overage.sql`) charges a stale reservation when the
   guest message has any assistant reply, which includes the limit reply and the fallback or
   holding reply. Rare scenario: a run hits the limit (event `released`, limit reply saved); later a
   manual Inngest rerun of that run calls `reserve_reply` again, the month now has room, so the
   released event is re-reserved (`used + 1`); `save_assistant_reply` returns the existing limit
   reply without charging, the event stays `reserved`, and two hours later the sweeper sees an
   "answered" message and charges it. The tenant pays for a reply the guest never got as an AI
   answer. Expected: the sweeper charges only when a real AI reply exists, and releases otherwise.

## Problem Statement

- The dev-stack migration hint recommends a destructive command without warning about the shared
  database, and the signing key check is in the wrong order; Inngest cannot be run alone.
- The inbox Dismiss catch hides Next's navigation errors.
- Four web integration test files can leak auth users when an OTP login fails midway.
- `sweep_stale_reservations` treats the limit reply and the fallback reply as a charged AI reply.

## Solution Statement

1. **dev-stack**
   - Move the hint into `src/preflight.ts` as an exported constant `MIGRATION_FAILED_HINT` (pure,
     unit-tested per `packages/dev-stack/AGENTS.md`) whose text tells the developer to read the
     output, explains that a migration from an unmerged branch (an ADW run under `trees/`) can cause
     it, and says to first check that no ADW run is active, because `yarn supabase db reset` wipes
     the database that run uses, and only then reset if they accept losing local data. `main.ts`
     logs that constant. The hint names commands only; it never spawns `db reset`.
   - Add a pure `supabaseSteps(alreadyRunning: boolean)` to `src/preflight.ts` that returns the
     ordered steps: `["check-signing-key", "migrate"]` when already running, `["start",
"check-signing-key", "migrate"]` otherwise. `ensureSupabase` in `main.ts` executes the steps in
     that order (the JWKS fetch and `checkRunningStackKid` move into their own function called for
     `check-signing-key`). A unit test pins the order.
   - Add `"dev:inngest": "inngest dev -u http://localhost:3005/api/inngest --port 8288"` to
     `apps/guest-communication-agent/package.json` and `"dev:inngest": "yarn workspace
guest-communication-agent dev:inngest"` to the root `package.json`. Document running web,
     agent and Inngest in three terminals (`yarn dev:web`, `yarn dev:agent`, `yarn dev:inngest`,
     after `yarn supabase start`) so one of them can be stopped alone. The supervisor's
     stop-all-on-exit behavior stays as is (it is the right default for `yarn dev`).
2. **Inbox Dismiss**: in `dismissAction`, `catch (error) { unstable_rethrow(error); ... }` with
   `unstable_rethrow` imported from `next/navigation`. Add a DOM test.
3. **Test user cleanup**: add `userIdsByEmail(service, emails)` to
   `apps/web/tests/integration/fixture-tenant.ts` (paginates `service.auth.admin.listUsers`,
   returns the ids whose email matches, case-insensitive). Each affected test pushes the email to
   `createdEmails` before `loginWithOtp`, and `afterAll` deletes the union of `createdUsers` and
   `await userIdsByEmail(service, createdEmails)` (deduplicated) through `deleteFixture`. Seeded
   demo emails are never pushed.
4. **Sweeper**: a new migration replaces `public.sweep_stale_reservations` (same signature, `create
or replace`) so `answered` requires an assistant reply whose `message_turn.turn_messages` does
   not mark it `"fallback": true`. That marker already exists: the agent saves the limit reply and
   the fallback/holding reply with `fallback: true` and a real AI reply with `fallback: false`
   (`apps/guest-communication-agent/src/tenant-agent/guest-reply.ts`). `reserve_reply` is not
   changed: with the sweeper fixed, a re-reserved event whose only reply is a non-AI reply is
   released, so the tenant is never charged for it. New pgTAP file covers both cases.

## Steps to Reproduce

1. dev-stack hint: read `packages/dev-stack/src/main.ts` lines 129 to 135: the only guidance is
   `yarn supabase db reset ... if you accept losing local data`, no mention of ADW runs.
2. dev-stack order: read `ensureSupabase` in `main.ts`: `migration up --local` (line 129) runs
   before the JWKS fetch (line 139) and `checkRunningStackKid` (line 155).
3. dev:inngest: `grep dev:inngest package.json apps/guest-communication-agent/package.json` finds
   nothing.
4. Dismiss: the new DOM test (Task 5) with `dismissQuestionAction` rejecting with an error whose
   `digest` is `NEXT_REDIRECT;replace;/auth/session-expired;307;` shows the "Could not dismiss"
   alert and the error never reaches an error boundary.
5. Test user leak: call `signInWithOtp({ email })` on an anon client and never verify: the user
   exists in `auth.users` and no current `afterAll` deletes it (the new integration case in Task 8
   proves the cleanup).
6. Sweeper: in pgTAP, reserve a message, save a reply with turn `{"fallback":true}`, force the event
   back to `reserved` with `updated_at` 3 hours ago, run `sweep_stale_reservations` as
   `service_role`: it returns `charged = 1` today (expected `released = 1`).

## Root Cause Analysis

1. The hint was written for a single-developer database; the shared use by ADW runs was not
   considered. The order follows the natural "start, migrate, verify" flow rather than the
   "verify trust first" requirement of #47. `yarn dev` was the only Inngest entry point because
   `SERVICES` is all-or-nothing by design.
2. A bare `catch {}` around a server action call catches Next's control-flow errors (redirect,
   notFound), which must propagate for the router to act on them.
3. `trackUser` needs a signed-in client, so it can only run after a successful login, while the
   user is created earlier by `signInWithOtp`.
4. The sweeper's `answered` predicate checks `message.role = 'assistant'` only. Every assistant
   reply has one row per guest message (partial UNIQUE), so the limit reply or fallback reply
   occupies that slot; `save_assistant_reply` on a rerun returns it without charging and the event
   stays `reserved`, which the sweeper then charges.

## Relevant Files

Use these files to fix the bug:

- `README.md` - root overview; its "One app alone" line lists `yarn dev:web` and `yarn dev:agent`,
  add `yarn dev:inngest`.
- `AGENTS.md` - Ports section mentions the dev commands; add `yarn dev:inngest` (8288).
- `.adw/project.md` - Protected forbids running the dev commands; add `yarn dev:inngest` (it starts
  a dev server). Keep in step with `AGENTS.md`.
- `docs/conditional-docs.md` - index; entries already exist for every doc touched here, so no new
  entry (only update if a condition changes).
- `docs/design/multi-tenant.md` - D3, D4, D8 (usage, reservations, charging) for the sweeper fix.
- `package.json` - root scripts; add `dev:inngest`.
- `knip.json` - check no change is needed for the new script (`ignoreBinaries`).
- `packages/dev-stack/AGENTS.md` - rules: pure logic in `preflight.ts` with unit tests, never spawn
  `db reset`, never print a value.
- `packages/dev-stack/src/main.ts` - migration hint and step order.
- `packages/dev-stack/src/preflight.ts` - home of the new `MIGRATION_FAILED_HINT` and
  `supabaseSteps`.
- `packages/dev-stack/src/preflight.unit.test.ts` - unit tests to extend.
- `packages/dev-stack/src/supervisor.ts` - reference only (stop-all-on-exit stays).
- `packages/dev-stack/README.md`, `packages/dev-stack/app_docs/one-command-local-dev.md` - document
  the new order, the hint and the three separate commands.
- `apps/guest-communication-agent/package.json` - add the `dev:inngest` script (`inngest-cli` is
  its devDependency).
- `apps/guest-communication-agent/AGENTS.md` - read before touching the agent package.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - reference: the limit reply and
  the fallback/holding reply are saved with `fallback: true`, AI replies with `fallback: false`.
- `apps/web/AGENTS.md` - web rules (absolute imports, no service role in `src/`).
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.tsx` - the Dismiss catch.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.dom.test.tsx` - DOM test to extend; its
  `next/navigation` mock must keep the real `unstable_rethrow`.
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.unit.test.tsx` - also mocks
  `next/navigation`; make the mock keep the real exports.
- `apps/web/app_docs/host-inbox.md` - document that a redirect from Dismiss propagates.
- `apps/web/tests/integration/fixture-tenant.ts` - add `userIdsByEmail`.
- `apps/web/tests/integration/local-supabase.ts` - reference: `loginWithOtp` creates the user in
  `signInWithOtp` before verifying.
- `apps/web/tests/integration/auth-errors.integration.test.ts`,
  `apps/web/tests/integration/host-content.integration.test.ts`,
  `apps/web/tests/integration/login.integration.test.ts`,
  `apps/web/tests/integration/guest-messages.integration.test.ts` - the four files with the
  `loginWithOtp` then `trackUser` pattern.
- `apps/web/app_docs/integration-test-fixture.md` - document `userIdsByEmail` and the
  track-by-email rule.
- `supabase/migrations/20261216103148_reservation_sweeper_rerun_overage.sql` - current
  `sweep_stale_reservations` and `reserve_reply` (read only, never edit).
- `supabase/migrations/20261216080914_plan_limits_cost_tracking.sql` - `save_assistant_reply`
  (returns the existing reply, charges only on insert; read only).
- `supabase/tests/reservation_sweeper.test.sql`, `supabase/tests/reserve_reply_rerun.test.sql` -
  models for the new pgTAP file (setup, `service_role`, aging `updated_at`).
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants`, `tests.authenticate_as_agent`.
- `supabase/app_docs/plan-limits-cost-tracking.md` - document that the sweeper charges only an AI
  reply.

### New Files

- `supabase/migrations/<timestamp>_sweeper_charges_ai_reply_only.sql` - created with
  `yarn supabase migration new sweeper_charges_ai_reply_only`.
- `supabase/tests/reservation_sweeper_ai_reply_only.test.sql` - pgTAP for both new cases.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Sweeper: new migration (supabase)

- `yarn supabase migration new sweeper_charges_ai_reply_only`. Never edit
  `20261216103148_reservation_sweeper_rerun_overage.sql`.
- In the new file, a header comment (issue #84, D8) explaining: the limit reply and the
  fallback/holding reply are saved with `message_turn.turn_messages.fallback = true`; a rerun of a
  limit-reached or failed run can re-reserve a released event whose message already holds such a
  reply, and `save_assistant_reply` then charges nothing, so the sweeper must not charge it either.
- `create or replace function public.sweep_stale_reservations(older_than interval default '2
hours', max_rows integer default 500, only_tenant uuid default null) returns table (released
integer, charged integer)`, body copied from the applied version with only the `answered`
  expression changed to:
  ```sql
  exists (
    select 1
    from public.message r
    join public.message_turn t on t.message_id = r.id
    where r.reply_to_message_id = e.message_id
      and r.role = 'assistant'
      and (t.turn_messages -> 'fallback') is distinct from 'true'::jsonb
  ) as answered
  ```
  (`is distinct from 'true'::jsonb`: a missing or `false` marker counts as an AI reply, a
  non-boolean value never raises a cast error.) Keep `security invoker`, `set search_path = ''`,
  the `older_than` check, `skip locked`, the `max_rows` clamp and the release writes unchanged.
- Re-state `comment on function public.sweep_stale_reservations(interval, integer, uuid)`: charged
  only when the guest message has an AI reply (not the limit, fallback or holding reply, marked
  `fallback` in its `message_turn`), else released and given back to its month.
- Re-state `revoke all ... from public, anon, authenticated; grant execute ... to service_role;`
  (harmless, keeps the grants explicit).
- No em-dashes.

### 2. Sweeper: pgTAP cases (supabase)

- Create `supabase/tests/reservation_sweeper_ai_reply_only.test.sql`, modelled on
  `reservation_sweeper.test.sql` and `reserve_reply_rerun.test.sql` (`begin; select plan(n);
select tests.seed_two_tenants(); ... select * from finish(); rollback;`). Use fresh ids that do
  not collide with other test files (for example messages `00000000-0000-0000-0005-0000000004a1`
  to `...04a4`, client ids `00000000-0000-0000-0007-0000000004a1` to `...04a4`).
- Case (a), re-reserve of a released event that already has the limit reply:
  - Put tenant A's current month at its limit before reserving (insert or update its
    `tenant_quota` row so `used = included + ceil(included * overage_percent / 100.0)`, as
    `reserve_reply_rerun.test.sql` does), then as the agent `reserve_reply(A1)` returns
    `limit_reached` and the event is `released`.
  - Save the limit reply: `save_assistant_reply(A1, 'The host will reply to you personally.',
'{"fallback":true}')`; event still `released`, `used` unchanged.
  - Give the month room (raise `included` or lower `used` as the service role), then
    `reserve_reply(A1)` again returns `reserved`, the event is `reserved` and `used` went up by 1
    (assert both: this pins the re-reserve behavior the issue names).
  - A rerun's `save_assistant_reply(A1, 'An AI answer', '{"fallback":false}')` returns the
    existing limit reply (same id), and the event stays `reserved` (nothing charged).
  - Age the event (`updated_at = now() - interval '3 hours'`), sweep as `service_role` with
    `only_tenant` A: `released = 1, charged = 0`, the event is `released`, `used` is back to its
    value before the re-reserve, and `quota_drift(A)` is empty.
- Case (b), a stale reservation whose only reply is the limit message, next to controls:
  - A2: reserve, save reply with `{"fallback":true}` (the limit text), force the event back to
    `reserved` (simulates a lost settle).
  - A3: reserve, save reply with `{"fallback":true}` and the fallback text (`Sorry, ...`), force back
    to `reserved`.
  - A4: reserve, save a real AI reply with `{"fallback":false}`, force back to `reserved`.
  - Age A2 to A4, sweep: A2 and A3 `released`, A4 `charged`; `used` dropped by exactly 2;
    `quota_drift(A)` empty; a second sweep returns `(0, 0)`.
- Before Task 1 is applied these cases fail (A2, A3 and A1 come back `charged`); after it they pass.
- Check the existing `reservation_sweeper.test.sql` still passes unchanged (its A1 reply uses
  `{"fallback":false}`, so it stays `charged`).

### 3. dev-stack: hint and step order (pure logic first)

- In `packages/dev-stack/src/preflight.ts` export:
  - `MIGRATION_FAILED_HINT`: one string, for example: "pending migrations failed to apply; read the
    output above. A migration from an unmerged branch (an ADW run under trees/) can cause this.
    Before `yarn supabase db reset`, check that no ADW run is active: a reset wipes the local
    database that run is using. Reset only then, and only if you accept losing local data". No
    em-dash, no value, key or kid.
  - `export type SupabaseStep = "start" | "check-signing-key" | "migrate";` and
    `supabaseSteps(alreadyRunning: boolean): SupabaseStep[]` returning
    `["check-signing-key", "migrate"]` or `["start", "check-signing-key", "migrate"]`.
- In `packages/dev-stack/src/preflight.unit.test.ts` add:
  - `MIGRATION_FAILED_HINT` mentions an ADW run and names `db reset` only after it (assert
    `indexOf("ADW") < indexOf("db reset")`), and contains no em-dash.
  - `supabaseSteps(true)` equals `["check-signing-key", "migrate"]`; `supabaseSteps(false)` equals
    `["start", "check-signing-key", "migrate"]` (the key check always precedes `migrate`).
- In `packages/dev-stack/src/main.ts`:
  - Split `ensureSupabase` into `startSupabase()`, `checkStackSigningKey(agentKid)` (the JWKS fetch
    and `checkRunningStackKid`, unchanged messages) and `migrateSupabase()` (logs
    `MIGRATION_FAILED_HINT` on failure, then exits with the code).
  - `ensureSupabase` runs `yarn supabase status`, logs "local Supabase already running" when it is,
    then executes `supabaseSteps(status.status === 0)` in order with a `switch`.
  - Update the header comment of `main.ts` (order: status, start if needed, signing key check,
    pending migrations). Supabase commands stay `status`, `start` and `migration up --local` only.

### 4. dev-stack: `yarn dev:inngest` and docs

- `apps/guest-communication-agent/package.json` scripts: `"dev:inngest": "inngest dev -u
http://localhost:3005/api/inngest --port 8288"`.
- Root `package.json` scripts: `"dev:inngest": "yarn workspace guest-communication-agent
dev:inngest"` (next to `dev:web` and `dev:agent`).
- Run `yarn knip` to confirm `inngest` resolves as a binary of `inngest-cli` (it already does for
  `yarn inngest` in the dev-stack services); only if knip reports it, adjust `knip.json` minimally.
- `packages/dev-stack/README.md` and `packages/dev-stack/app_docs/one-command-local-dev.md`:
  - New order: status, start if needed, signing key check, then pending migrations.
  - The migration failure hint and why (shared database with ADW runs).
  - "Running services separately" section: when a test step needs to stop one service alone (for
    example only Inngest), skip `yarn dev` and run, after `yarn supabase start`, in three
    terminals: `yarn dev:web` (needs `INNGEST_DEV=1` in `apps/web/.env.development`, see its
    `.env.example`), `yarn dev:agent` and `yarn dev:inngest`. Ctrl+C in one terminal stops only
    that service. Note that `yarn dev` still stops everything when one service exits.
- Root `README.md` "One app alone" line: add `yarn dev:inngest` (Inngest Dev Server alone, 8288).
- Root `AGENTS.md` Ports: mention `yarn dev:inngest` also starts the 8288 Inngest Dev Server.
- `.adw/project.md` Protected: add `yarn dev:inngest` to the list of commands never run (it starts
  a dev server); Ports: 8288 is also started by `yarn dev:inngest`.

### 5. Inbox Dismiss: rethrow Next's errors (apps/web)

- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.tsx`: import `unstable_rethrow` from
  `next/navigation` (with `useRouter`); in `dismissAction`, `catch (error) { unstable_rethrow(error);
reopenHere(id); setDismissFailed(...); }`. Update the comment above `dismissAction`: a redirect
  (expired session) or other Next navigation error propagates; only a real failure reopens the card
  with the error.
- `inbox-live-refresh.dom.test.tsx`: change the `next/navigation` mock to keep the real module:
  `vi.mock("next/navigation", async (importOriginal) => ({ ...(await
importOriginal<typeof import("next/navigation")>()), useRouter: () => router }))`.
- Same change in `inbox-live-refresh.unit.test.tsx` (so `unstable_rethrow` is defined there too).
- Add a DOM test "does not show a redirect as the dismiss error":
  - `dismissQuestionAction.mockRejectedValueOnce(redirectError)` where `redirectError =
Object.assign(new Error("NEXT_REDIRECT"), { digest:
"NEXT_REDIRECT;replace;/auth/session-expired;307;" })`.
  - Render inside a small test-local error boundary class component that stores the caught error
    and renders a marker `<p>boundary</p>` (silence `console.error` with a `vi.spyOn` restored in
    the test).
  - Click Dismiss inside `await act(async () => ...)`.
  - Assert: the boundary caught the error whose `digest` starts with `NEXT_REDIRECT`, and the text
    "Could not dismiss" is nowhere in the document.
  - Fails before the fix (the catch swallows it and the alert shows), passes after.
- The existing "keeps a card open after a failed Dismiss" test must still pass (a plain `Error`
  is not rethrown).
- `apps/web/app_docs/host-inbox.md`: one line in the Dismiss failure section: a redirect from the
  action (expired session) is rethrown with `unstable_rethrow`, so the host goes to login instead of
  seeing the error line.

### 6. Test user cleanup helper (apps/web)

- `apps/web/tests/integration/fixture-tenant.ts`: add
  `export async function userIdsByEmail(service: SupabaseClient, emails: string[]):
Promise<string[]>`: returns `[]` for no emails; otherwise pages through
  `service.auth.admin.listUsers({ page, perPage: 1000 })` (stop when a page returns fewer than
  `perPage` users), `check` each error, and returns the ids whose lowercased email is in the
  lowercased set. Comment: the user exists from `signInWithOtp` on, so a test records the email
  before logging in and resolves ids here in `afterAll`, even when the code check failed.
  `deleteFixture` still refuses seeded ids.

### 7. Track by email in the four integration test files (apps/web)

- In `auth-errors`, `host-content`, `login` and `guest-messages` integration tests: add
  `const createdEmails: string[] = [];` next to `createdUsers`.
- Before every `loginWithOtp(env, email)` with a fresh email, push the email to `createdEmails`
  first (compute the email into a variable, push, then log in). Keep `trackUser` where the id is
  used for something else (for example `ownerId`), but the cleanup no longer depends on it.
- Never push a seeded demo email (`DEMO_SEED.hostEmail`, `DEMO_SEED.hostBEmail`).
- In each `afterAll`: `const userIds = [...new Set([...createdUsers, ...(await
userIdsByEmail(service, createdEmails))])];` and pass `userIds` to `deleteFixture`, keeping the
  existing leftover assertions.

### 8. Integration case proving the cleanup (apps/web)

- In `auth-errors.integration.test.ts`, add a case: an anon client calls
  `auth.signInWithOtp({ email })` for a fresh email pushed to `createdEmails` first, and never
  verifies. Assert `userIdsByEmail(service, [email])` returns one id (the leak the old pattern left
  behind). The file's `afterAll` then deletes it; add an assertion after `deleteFixture` in
  `afterAll` that `userIdsByEmail(service, createdEmails)` is empty.
- The test uses the anon client only for the sign-in, the service client only to look up and
  delete (as the fixture rule says).

### 9. Validation

- Run every command in `Validation Commands`, in order. Fix any failure at its cause, never by
  weakening a test, a rule or a policy.

## Test Coverage

- `packages/dev-stack/src/preflight.unit.test.ts` (unit, Vitest): `MIGRATION_FAILED_HINT` warns
  about an active ADW run before naming `db reset`, and `supabaseSteps` puts the signing key check
  before `migrate` whether or not the stack is running. Fails before the fix (neither export
  exists, and the old order was migrate first).
- `apps/web/src/app/dashboard/inbox/inbox-live-refresh.dom.test.tsx` (DOM, Vitest jsdom): a
  Dismiss action rejecting with a `NEXT_REDIRECT` error reaches the error boundary and never shows
  "Could not dismiss". Fails before the fix (the catch swallowed it).
- `apps/web/tests/integration/auth-errors.integration.test.ts` (integration, local Supabase): a user
  created by `signInWithOtp` without a verified code is found by email and deleted in `afterAll`.
- `supabase/tests/reservation_sweeper_ai_reply_only.test.sql` (pgTAP): (a) a released event that
  already holds the limit reply is re-reserved and the sweep releases it with no drift; (b) a stale
  reservation whose only reply is the limit or fallback reply is released, an AI reply is charged.
  Fails before the new migration (they come back `charged`).
- `yarn dev:inngest` itself: no test needed; it is a one-line package script, and ADW must never
  run it (it starts a dev server).
- Browser coverage: none needed. The profile has no E2E suite and no workspace a run may start;
  the Dismiss change is covered by the DOM test, and the rest has no browser surface. The reviewer
  checks it from the diff and the DOM test output.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run typecheck --filter=./packages/dev-stack --filter=./apps/web --filter=./apps/guest-communication-agent` - types of every touched workspace.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint (dev-stack has no lint script by design).
- `yarn prettier --check .` - format, including the new SQL-adjacent docs and package files.
- `yarn knip` - dead code; confirms `userIdsByEmail`, `MIGRATION_FAILED_HINT`, `supabaseSteps` are used and the new script's binary resolves.
- `yarn turbo run test --filter=./packages/dev-stack` - new hint and step-order unit tests.
- `yarn supabase start` - local stack (idempotent) for the web integration tests and pgTAP.
- `yarn supabase db reset` - rebuilds the local database from `supabase/migrations/` including the new migration (local only).
- `yarn supabase test db` - pgTAP: the new sweeper file plus `reservation_sweeper`, `reserve_reply_rerun`, `save_assistant_reply` and every other file.
- `yarn turbo run test --filter=./apps/web` - DOM test for the redirect rethrow, the existing Dismiss tests, and the integration tests with the new cleanup case (run against the local stack).
- `yarn turbo run test --filter=./apps/guest-communication-agent` - no regression in the agent (only its package.json changed).
- `yarn turbo run build --filter=./packages/dev-stack --filter=./apps/web --filter=./apps/guest-communication-agent` - build of the touched workspaces.
- `yarn turbo run build` - unfiltered build, since `supabase/` and root config changed.
- `git diff --name-status origin/develop -- supabase/migrations` - every line must start with `A` (a new migration only); an `M` means an applied migration was edited.
- `git diff origin/develop | perl -CSD -ne 'print if /\x{2014}/'` - prints nothing when the change has no em-dashes.

## Notes

- No new dependency. `unstable_rethrow` ships with Next 16 (`next/navigation`); `inngest-cli` is
  already a devDependency of `apps/guest-communication-agent`.
- `reserve_reply` is intentionally unchanged: refusing a re-reserve when any reply exists would
  need a new status the agent must handle. With the sweeper counting only AI replies, a re-reserved
  event whose message holds only a limit or fallback reply is held for at most `older_than` (2
  hours) and then given back, so the tenant is never charged for it. If a later issue wants the
  rerun to skip the model call too, it can add that check in `reserve_reply` then.
- The `fallback` marker lives in `message_turn.turn_messages` (written by `save_assistant_reply`
  from the agent's `ReplyTurn`). The holding reply after an escalation is also `fallback: true` and
  is correctly not charged.
- Item 3 names `auth-errors` and `host-content`; `login` and `guest-messages` use the identical
  `loginWithOtp` then `trackUser` pattern and leak the same way, so they get the same fix.
- In the real app, Next handles a server action redirect in the router; `unstable_rethrow` makes
  sure the client-side catch never hides that error, which is what the issue asks for.
- ADW never runs `yarn dev`, `yarn dev:web`, `yarn dev:agent` or `yarn dev:inngest`.
- Commits: `fix(dev-stack): ...`, `fix(web): ...` (scope as the profile says: the workspace name),
  `fix(db): ...`, and no scope for the root/docs/spec parts or a multi-workspace commit. No
  `Co-Authored-By` line.
