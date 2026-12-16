# Integration test fixture tenant

**Specifications:**

- specs/issue-64-adw-ae4b20a9-sdlc_planner-web-integration-test-data-cleanup.md

The web integration tests that sign up users or create guests, conversations or messages run on a
fixture tenant they create in `beforeAll` and delete in `afterAll`, never on a seeded unit. A run
leaves the local database as it found it.

## What it is

`apps/web/tests/integration/fixture-tenant.ts` is test-only and local-only. It is the single file
under `apps/web/tests/` that uses the service role key. It reads the key from
`yarn supabase status -o env` (never from an env file or `process.env`), refuses a non-local API
URL, never logs the key, and is never imported from `src/`. The service client only sets up and
tears down; the code under test keeps using the anon key and the user's session.

Exports:

- `localServiceClient()`: the service role client of the local stack, or `null` when the stack is
  not running, the key is missing or the URL is not local. The tests then skip, as they do when
  the stack is down.
- `createFixtureTenant(service, stack)`: creates a host user (`fixture-host-<uuid>@test.local`,
  email confirmed), a `pro` tenant with that user as `owner` in `tenant_member`, then, by the
  owner's own session (the service role may not run the timezone check), a property in
  `Europe/Lisbon` and a `chat_enabled` unit. Returns `{ tenantId, propertyId, unitId, host }`. On
  any failure it deletes the partial fixture and rethrows.
- `signedInClient(stack, host)`: an anon client signed in as the fixture host.
- `trackUser(client)`: the id of the user the client is signed in as, so a test can record every
  user it creates (OTP guests, new hosts).
- `deleteFixture(service, { tenantIds, userIds })`: refuses any seeded demo id (the demo hosts and
  their tenants), deletes the tenants, then each auth user, and returns the leftover counts
  `{ guest, conversation, message, tenant }`.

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

All five hashes are identical in the three readings. Auth users and tenants are not in the query:
the `auth-errors` and `host-content` integration tests may still leave auth users (and
`host-content` one tenant), as the issue 64 spec records. They create no guest, conversation or
message.

## Adding an integration test that writes guest data

Follow `login.integration.test.ts` and `guest-messages.integration.test.ts`:

1. In `beforeAll`, get `localServiceClient()` and skip when it is `null`; then
   `createFixtureTenant(service, stack)`.
2. Chat only on `fixture.unitId`, never on a seeded unit.
3. Push the id of every user the test signs up with `trackUser(client)`.
4. In `afterAll`, call `deleteFixture` with the fixture tenant id and every tracked user id plus
   `fixture.host.userId`, and assert
   `expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 })`.

Never call `ensure_guest` or `ensure_conversation` as a seeded user. Never import the fixture from
`src/`, and never add the service role key to `TEST_ENV_KEYS` in `vitest.config.ts`.
