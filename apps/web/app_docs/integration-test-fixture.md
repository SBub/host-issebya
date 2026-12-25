# Integration test fixture tenant

**Specifications:**

- specs/issue-64-adw-ae4b20a9-sdlc_planner-web-integration-test-data-cleanup.md
- specs/issue-84-adw-ce1809ae-sdlc_planner-bundle-review-followup-fixes.md
- specs/issue-87-adw-b163fc93-sdlc_planner-review-nits-cleanup.md
- specs/issue-265-adw-1ad89b94-sdlc_planner-decouple-integration-tests-demo-data.md
- specs/issue-267-adw-71034f1f-sdlc_planner-free-plan-guest-messaging-rate-limit.md

The web integration tests that sign up users or create guests, conversations or messages run on a
fixture tenant they create in `beforeAll` and delete in `afterAll`, never on a seeded unit. A run
leaves the local database as it found it.

## What it is

`apps/web/tests/integration/fixture-tenant.ts` is test-only and local-only. It is the single file
under `apps/web/tests/` that uses the service role key. It reads the key from
`yarn supabase status -o env` (never from an env file or `process.env`), refuses a non-local API
URL, never logs the key, and is never imported from `src/`. The service client only sets up and
tears down, and sets the local database switch for bookings (issue #197); the code under test keeps using the anon key and the user's session.

Exports:

- `localServiceClient()`: the service role client of the local stack, or `null` when the stack is
  not running, the key is missing or the URL is not local. The tests then skip, as they do when
  the stack is down.
- `createFixtureTenant(service, stack, { plan })`: creates a host user (`fixture-host-<uuid>@test.local`,
  email confirmed), a tenant (`plan` is `pro` by default, or `free`, issue #267) with that user as `owner` in `tenant_member`, then, by the
  owner's own session (the service role may not run the timezone check), a property in
  `Europe/Lisbon` and a `chat_enabled` unit. Returns
  `{ tenantId, tenantName, propertyId, unitId, host }`. On any failure it deletes the partial
  fixture and rethrows.
- `signedInClient(stack, host)`: an anon client signed in as the fixture host.
- `trackUser(client)`: the id of the user the client is signed in as, so a test can record every
  user it creates (OTP guests, new hosts).
- `userIdsByEmail(service, emails)`: the ids of the users with these emails (case-insensitive,
  paged through `auth.admin.listUsers`), for cleanup. The user exists from `signInWithOtp` on, so
  a test records the email before it logs in and `cleanupFixture` resolves the ids in `afterAll`,
  even when the mail read or the code check failed. `deleteFixture` still refuses the seeded ids.
- `deleteFixture(service, { tenantIds, userIds })`: refuses any seeded demo id (the demo hosts and
  their tenants), deletes the tenants, then each auth user, and returns the leftover counts
  `{ guest, conversation, message, tenant }`.
- `cleanupFixture(service, { tenantIds, userIds, emails })`: the `afterAll` cleanup of a test that
  records emails. It deletes the tenants and the known users first (`deleteFixture`), then the
  users found by email (`userIdsByEmail`), so a failure to list the users never leaves the fixture
  tenants behind. One failing phase does not skip the other; any error is rethrown at the end.
  Returns the merged leftover counts.
- `holdBookingsEnabled(service)` (issue #197): turns `platform_setting.bookings_enabled` on and
  returns the function that restores the previous value. `booking.integration.test.ts` and
  `platform-fee.integration.test.ts` call it in `beforeAll` (with
  `BOOKINGS_SWITCH_HOOK_TIMEOUT_MS`) and call the returned function in `afterAll`. The switch is
  one row shared by every test file and every checkout on the machine, so the holder keeps a lock
  (a listening port, 127.0.0.1:54538) and the others wait: without it, one file's restore refuses
  the other's holds with `bookings_disabled`. Local-only like the rest, never imported from `src/`.

## Never assert mutable demo data

Integration tests never assert values a person can change by using the app locally: a seeded
tenant's plan or name, a seeded unit's `chat_enabled`, prices or existence, or the bookings switch
(`platform_setting.bookings_enabled`). The local database is shared with manual testing and the
pre-push hook runs these tests, so upgrading the demo host to Pro by hand would block every push.

- Do instead: create a fixture tenant and assert its values. For the platform-wide bookings
  switch, hold it with `holdBookingsEnabled` and restore it in `afterAll`.
- Still allowed: the fixed seeded ids (`tests/integration/demo-seed.ts`), and logging in as a
  seeded user to check isolation.

## Cascades it relies on

- Deleting an auth user cascades `guest.user_id -> auth.users`, then `conversation -> guest` and
  `message -> conversation`. A guest's conversations and messages go with it, even on another
  tenant (also on a seeded unit).
- Deleting a tenant cascades its memberships, properties, units, conversations and messages.

That is why the hashes below stay stable even when a test fails midway, as long as `afterAll`
runs.

## Acceptance check

A read-only query over the local database (no write, no reset):

```
docker exec supabase_db_host-issebya psql -U postgres -At -c "select
  (select md5(coalesce(string_agg(q::text, ',' order by q.id), '')) from public.unanswered_question q),
  (select md5(coalesce(string_agg(c::text, ',' order by c.id), '')) from public.conversation c),
  (select md5(coalesce(string_agg(m::text, ',' order by m.id), '')) from public.message m),
  (select md5(coalesce(string_agg(g::text, ',' order by g.id), '')) from public.guest g),
  (select md5(coalesce(string_agg(k.id || coalesce(k.embedding::text, '') || coalesce(k.embedded_hash, ''), ',' order by k.id), '')) from public.kb_document k)"
```

Procedure:

1. `yarn supabase start`, then `yarn supabase db reset`.
2. Run the query.
3. `yarn turbo run test --filter=./apps/web`, then run the query.
4. Run the tests again, then run the query.

All five hashes are identical in the three readings. Every web integration test deletes the users
and tenants it creates, so the counts of `auth.users` and `public.tenant` are also unchanged
(read-only):

```sh
docker exec supabase_db_host-issebya psql -U postgres -At -c "select (select count(*) from auth.users), (select count(*) from public.tenant)"
```

## CI

The `db` job of `.github/workflows/ci.yml` runs the integration tests of `apps/web` and
`apps/guest-communication-agent` on the runner's own local stack with `REQUIRE_LOCAL_STACK=1` (a
missing stack or service key fails instead of skipping, through `skipOrFail` in
`tests/integration/local-supabase.ts`) and `REQUIRE_OTP_CODE=1` (no token-hash fallback, through
`readOtp`). Both flags are `passThroughEnv` of the test tasks in `turbo.json`. The stack probes in
both apps go through `probeFetch` from `packages/test-utils` and retry, 3 attempts of 5 s each, so
a slow answer from the shared runner's stack is not read as a missing stack.

On a pull request into `main` that adds a migration, the `old-code-new-schema` job runs the same tests
with the same flags, but from `main`'s code against the pull request's schema (see
`supabase/app_docs/backward-compatible-migrations.md`).

## Adding an integration test that writes guest data

Follow `login.integration.test.ts` and `guest-messages.integration.test.ts`:

1. Get `localServiceClient()` at module level, skip with `describe.skipIf(!env || !service)` and
   report the reason through `skipOrFail`; in `beforeAll`, `createFixtureTenant(service, stack)`.
2. Chat only on `fixture.unitId`, never on a seeded unit.
3. Record the email of every user the test signs up (push it to a list) before calling
   `loginWithOtp`. `trackUser(client)` alone leaks the user when login fails after the OTP was
   sent.
4. In `afterAll`, call `cleanupFixture` with the fixture tenant id, `fixture.host.userId` and those
   emails, and assert
   `expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 })`.

Never call `ensure_guest` or `ensure_conversation` as a seeded user. Never import the fixture from
`src/`, and never add the service role key to `TEST_ENV_KEYS` in `vitest.config.ts`.
