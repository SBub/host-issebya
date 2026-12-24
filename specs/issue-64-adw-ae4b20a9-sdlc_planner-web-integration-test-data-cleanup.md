# Chore: apps/web integration tests own and delete their guest data

## Metadata

issue_number: `64`
adw_id: `ae4b20a9`
issue_json: `{"number":64,"title":"tech debt: The apps/web integration tests still leave rows in the shared local database. I ran the spec's accep","body":"Raised by the ADW review of https://github.com/SBub/host-issebya/pull/63 (run 527cccb0). The login and guest-messages web integration tests leave guest sign-ups, their guest rows, and conversations and messages on the seeded Sea View unit. Suggested resolution: a test-only, local-only web fixture equivalent to apps/guest-communication-agent/tests/tenant-agent/fixture-tenant.ts, with a documented exception in apps/web/AGENTS.md; run the tests against a fixture tenant and unit instead of Sea View, and assert in afterAll that no guest, conversation or message row of the created users or tenant remains. Acceptance: the md5 check in the Notes of specs/issue-58-adw-527cccb0-sdlc_planner-m2-1-review-follow-ups.md returns identical hashes before and after yarn turbo run test --filter=./apps/web. Original issue: #58"}`

## Chore Description

Running `yarn turbo run test --filter=./apps/web` against the local Supabase changes the
`conversation`, `message` and `guest` md5 hashes of the acceptance check in the Notes of
`specs/issue-58-adw-527cccb0-sdlc_planner-m2-1-review-follow-ups.md`. Two files are responsible:

- `apps/web/tests/integration/login.integration.test.ts`: OTP-logged-in guests (`guest-1`,
  `guest-2`, `guest-own-unit`) and host B call `ensure_guest` and `ensure_conversation` on the seeded
  Sea View unit (`DEMO_SEED.chatUnitId`); the seeded demo host calls `ensure_guest`, which creates a
  `guest` row for a seeded user that the test can never delete. It also leaves the auth users and
  the tenants made by `create_tenant` (`host-a`, `host-b`, `new-host`).
- `apps/web/tests/integration/guest-messages.integration.test.ts`: two guests, a conversation on
  Sea View and about five messages.

Deleting those rows needs the service role, and `apps/web/AGENTS.md` forbids it in web tests. This
chore takes option (a) of the issue: a test-only, local-only fixture under
`apps/web/tests/integration/`, modelled on
`apps/guest-communication-agent/tests/tenant-agent/fixture-tenant.ts`, with a documented, narrow
exception in `apps/web/AGENTS.md`. The service role client is used only for setup and teardown; the
code under test keeps using the anon key and the user's session.

Why the cleanup works: `guest.user_id` references `auth.users` on delete cascade,
`conversation.guest_id` references `guest` on delete cascade, and `message` references
`conversation` on delete cascade; `conversation`, `message`, `property` and `property_unit` also
cascade from `tenant`. So deleting the users a test created and the tenants it created removes
every `guest`, `conversation` and `message` row it made, wherever they live. Chat flows move from
Sea View to a fresh pro fixture tenant and unit, so even a failed teardown never touches seeded data.

Option (b), a guest self-delete RPC, is product scope and is not part of this chore.

## Relevant Files

Use these files to resolve the chore:

- `README.md`, `AGENTS.md` - repository conventions (yarn only, Conventional Commits, documentation
  pattern, `docs/conditional-docs.md` upkeep).
- `.adw/project.md` - profile: test commands, Protected rules (service role in `apps/web` `src/`
  forbidden; local-only Supabase), commit scope (the workspace name `web`).
- `docs/conditional-docs.md` - documentation index; the `## apps/web` section gets a new entry.
- `apps/web/AGENTS.md` - the rule "never the service role key" for integration tests; gets the
  documented exception.
- `apps/web/README.md` - `## Tests` section describes the integration tests; mention the fixture.
- `apps/web/app_docs/login.md`, `apps/web/app_docs/guest-messages.md` - feature docs for the two
  flows under test (`ensure_guest`, `ensure_conversation`, `send_guest_message`, Realtime). Read for
  context; adjust any sentence that says the tests run on the seeded unit.
- `apps/web/tests/integration/login.integration.test.ts` - moves guest chat flows to the fixture
  unit, tracks and deletes every user and tenant it creates, asserts no leftovers.
- `apps/web/tests/integration/guest-messages.integration.test.ts` - same, for the message flow.
- `apps/web/tests/integration/local-supabase.ts` - `localSupabase`, `anonClient`, `loginWithOtp`;
  `loginWithOtp` must also return the user id (or a helper gets it) so the test can track it.
- `apps/web/tests/integration/demo-seed.ts` - seeded ids; stays, still used for read-only checks.
- `apps/web/scripts/local-supabase-env.ts` - `readSupabaseStatusEnv` and `isLocalUrl`, reused by the
  fixture to read `SERVICE_ROLE_KEY` from `yarn supabase status -o env` and refuse non-local URLs.
- `apps/web/scripts/admin-set-plan.ts` - the existing local-only service role precedent to mirror.
- `apps/web/vitest.config.ts` - comment says "The service role key never reaches a test"; the env
  allow list stays as is (the key is never in env), but the comment must be made accurate.
- `apps/guest-communication-agent/tests/tenant-agent/fixture-tenant.ts` and
  `apps/guest-communication-agent/tests/outbox/local-service-stack.ts` - the model to copy (create
  pro tenant with service role, owner membership, property and chat unit by the owner's session,
  `deleteFixture` returning leftover counts).
- `supabase/migrations/20261210205600_guest_conversation_schema.sql` - the cascades this relies on.
- `supabase/seed.sql` - the demo tenant (Sea View) that must stay untouched.
- `knip.json` - `apps/web` entry already covers `tests/**/*.ts`; no change expected, verify knip.
- `specs/issue-58-adw-527cccb0-sdlc_planner-m2-1-review-follow-ups.md` - the md5 acceptance query.

### New Files

- `apps/web/tests/integration/fixture-tenant.ts` - test-only, local-only service role fixture:
  creates a pro tenant with an owner, property and chat-enabled unit; deletes tenants and users;
  reports leftovers.
- `apps/web/app_docs/integration-test-fixture.md` - feature doc for the fixture and the cleanup rule.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before changing

- Read `apps/web/AGENTS.md`, `apps/web/app_docs/login.md`, `apps/web/app_docs/guest-messages.md`
  and the `## apps/web` section of `docs/conditional-docs.md`.
- Read both agent fixture files named above; the web fixture mirrors them.

### 2. Add `apps/web/tests/integration/fixture-tenant.ts`

- Header comment: test-only, local-only; the only file under `apps/web/tests/` that uses the
  service role key; reads it from `yarn supabase status -o env` through `readSupabaseStatusEnv`
  (import from `../../scripts/local-supabase-env`, as `local-supabase.ts` does), never from an env
  file or `process.env`; refuses a non-local `API_URL` with `isLocalUrl`; never logs the key; used
  only for setup and teardown, never to exercise the code under test. Never imported from `src/`.
- `export async function localServiceClient(): Promise<SupabaseClient | null>`: returns a
  `createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })`
  or `null` when the stack is not running, the key is missing or the URL is not local.
- `export interface FixtureTenant { tenantId; propertyId; unitId; host: { email; password; userId } }`.
- `export async function createFixtureTenant(service, stack: { url; anonKey }): Promise<FixtureTenant>`:
  same steps as the agent fixture: `service.auth.admin.createUser({ email: fixture-host-<uuid>@test.local, password, email_confirm: true })`,
  insert `tenant` (plan `pro`) and `tenant_member` (role `owner`) with the service client, then
  sign the owner in with password on an anon client and insert the `property` (timezone
  `Europe/Lisbon`) and a `property_unit` with `chat_enabled: true`. On any failure delete the
  partial fixture, then rethrow. Also export `signedInClient(stack, host)`.
- `export async function trackUser(client: SupabaseClient): Promise<string>` or equivalent: returns
  `(await client.auth.getUser()).data.user.id`, throwing when absent, so tests can record every
  OTP-created user.
- `export interface FixtureLeftovers { guest: number; conversation: number; message: number; tenant: number }`.
- `export async function deleteFixture(service, { tenantIds, userIds }): Promise<FixtureLeftovers>`:
  delete `tenant` rows `in("id", tenantIds)` (cascades properties, units, conversations, messages,
  memberships), then `service.auth.admin.deleteUser` for each user id (cascades `guest`, and through
  it every conversation and message of that guest, including any on a seeded unit). Return counts:
  `guest` by `user_id in userIds`, `conversation` and `message` by `tenant_id in tenantIds`, and
  `tenant` by `id in tenantIds` (a conversation of a deleted guest on another tenant is gone by
  cascade once `guest` is 0). Skip a count on an empty list (0).
- Never delete a seeded id: guard `deleteFixture` to throw if any id equals a `DEMO_SEED` user or
  tenant id (import `DEMO_SEED` from `./demo-seed`).

### 3. Let tests record the users they create

- In `apps/web/tests/integration/local-supabase.ts`, leave `loginWithOtp` returning the client.
  Tests call the fixture's `trackUser` right after each `loginWithOtp` with a fresh email, pushing
  the id into a per-file `createdUsers: string[]`. Do not track the seeded demo host or host B.

### 4. Rewrite `login.integration.test.ts` around the fixture

- At module level: `const service = env ? await localServiceClient() : null;` and make the suite
  `describe.skipIf(!env || !service)`. Warn when the service client is missing, like the existing
  skip warning.
- `beforeAll`: `fixture = await createFixtureTenant(service, env)`; push `fixture.tenantId` into
  `createdTenants` and `fixture.host.userId` into `createdUsers`.
- `afterAll`: `const leftovers = await deleteFixture(service, { tenantIds: createdTenants, userIds: createdUsers })`
  then `expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 })`.
- Test "isolates tenants and guests": track `hostA`, `hostB`, `guest1`, `guest2` and push
  `tenantA.data`, `tenantB.data` into `createdTenants`. Replace every `DEMO_SEED.chatUnitId` with
  `fixture.unitId` and the expectation `tenant_id` `DEMO_SEED.tenantId` with `fixture.tenantId`.
  The free-plan refusal on host A's own unit stays. The "seeded unit without chat refuses" check
  stays on `DEMO_SEED.noChatUnitId` (it inserts nothing). Keep the existing property delete in
  `finally` (harmless; the tenant delete also covers it) or drop it in favour of the tenant
  cleanup, whichever keeps the test clearest.
- `requireDemoSeed` stays where a seeded id is still used (`noChatUnitId`, demo host test).
- Test "routes a new login": track the user and push `created.data` into `createdTenants`.
- Test "lets the seeded demo host log in": keep the demo host login, `getUser` id check,
  `loadMemberTenants` and the read-only `isOwnUnit(demoHost, DEMO_SEED.chatUnitId)` and
  `stayChatView` checks. Move the database refusal off the demo host so it creates no seeded
  `guest` row: sign in `fixture.host` with `signedInClient`, call `ensure_guest` and
  `ensure_conversation` on `fixture.unitId`, expect `42501` and the message
  `a host cannot chat on their own property`. The `guest-own-unit` guest (tracked) checks
  `isOwnUnit(guest, fixture.unitId)` is false and opens a conversation on `fixture.unitId`.
  Update the test title to match (for example "lets the seeded demo host log in and refuses a
  host a chat on their own unit").
- Test "logs out": track the user before `signOut`.

### 5. Rewrite `guest-messages.integration.test.ts` around the fixture

- Same module-level service client, `skipIf`, `beforeAll` fixture and `afterAll` leftover assertion
  as step 4.
- Track `guest1` and `guest2`; replace `DEMO_SEED.chatUnitId` with `fixture.unitId`; drop
  `requireDemoSeed` and the `DEMO_SEED` import if no longer used (knip and lint would flag dead
  code). Realtime is unchanged: `message` is in the `supabase_realtime` publication for every
  tenant.

### 6. Leave the other web integration tests as they are, noting them

- `auth-errors.integration.test.ts` (one OTP user, no guest row) and
  `host-content.integration.test.ts` (users and one tenant, no guest, conversation or message) do
  not affect the three hashes. Optionally apply the same `trackUser` and `deleteFixture` cleanup to
  them if it stays small; if not, list them in the PR as remaining auth/tenant leftovers.

### 7. Document the exception

- `apps/web/AGENTS.md`: extend the integration test rule: they never use the service role key,
  except `tests/integration/fixture-tenant.ts`, which is test-only and local-only, reads the key
  from `yarn supabase status -o env`, refuses a non-local URL, is used only to create and delete
  fixture tenants and the users a test created, and is never imported from `src/`. Every test that
  creates users, guests or conversations must run on a fixture tenant and delete what it created
  in `afterAll`, asserting no leftovers. Keep the `src/` rule untouched.
- `apps/web/vitest.config.ts`: correct the comment ("The service role key never reaches a test")
  to say it never reaches the test environment; only `tests/integration/fixture-tenant.ts` reads
  it at run time from `yarn supabase status -o env`. Do not add it to `TEST_ENV_KEYS`.
- `apps/web/README.md` `## Tests`: one or two sentences: the integration tests chat on a fixture
  tenant they create and delete, and leave no rows in the local database.
- New feature doc `apps/web/app_docs/integration-test-fixture.md`: what the fixture does, the
  cascades it relies on, the md5 acceptance query (copied from the issue-58 spec Notes), and how
  to add a new integration test that writes guest data.
- `docs/conditional-docs.md`: append at the end of the `## apps/web` section:
  `apps/web/app_docs/integration-test-fixture.md` with conditions: when writing an integration test
  that signs up users or creates guests, conversations or messages; when changing
  `tests/integration/fixture-tenant.ts` or the service role exception; when a test run changes the
  local database hashes.
- `apps/web/app_docs/login.md` and `guest-messages.md`: fix any sentence saying the integration
  tests chat on Sea View.
- No em-dashes anywhere.

### 8. Acceptance check against the local database

- `yarn supabase start`, `yarn supabase db reset` (local only, profile Tests section).
- Run the md5 query from the issue-58 spec Notes, then `yarn turbo run test --filter=./apps/web`,
  then the query again; run the test command a second time and the query a third time. All five
  hashes must be identical across all three readings. The query only reads, through
  `docker exec supabase_db_host-issebya psql -U postgres -At -c "..."`.

### 9. Run the Validation Commands

## Test Coverage

- The rewritten `apps/web/tests/integration/login.integration.test.ts` and
  `guest-messages.integration.test.ts` (layer `*.integration.test.ts`, Vitest against local
  Supabase) each end with an `afterAll` assertion that `deleteFixture` reports
  `{ guest: 0, conversation: 0, message: 0, tenant: 0 }` for the users and tenants the file created.
  It fails without this change (no cleanup path exists, so guest and conversation rows remain) and
  catches any future test step that creates guest data outside the tracked users or fixture tenant.
- The md5 acceptance check (step 8) is the end-to-end proof that nothing else in the local
  database changes; it is a manual check reported in the PR, not a new automated layer.
- No unit test for `fixture-tenant.ts`: it is test infrastructure that only talks to the database,
  and the integration tests above exercise every function of it.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web` - the fixture and the rewritten tests type-check.
- `yarn turbo run lint --filter=./apps/web` - lint, including `no-secrets` and security rules on the new fixture.
- `yarn prettier --check .` - formatting of code and docs.
- `yarn knip` - no unused export (e.g. `DEMO_SEED` fields or `requireDemoSeed`) left behind.
- `yarn turbo run test --filter=./apps/web` - unit and integration tests pass, including the leftover assertions.
- `yarn turbo run build --filter=./apps/web` - the app still builds; nothing under `src/` imports the fixture.
- `yarn supabase start` - local stack up (idempotent), needed by the integration tests.
- `yarn supabase db reset` - local only, fresh seed before the acceptance check.
- `yarn supabase test db` - pgTAP still green (no schema change expected).
- `grep -rn "SERVICE_ROLE\|service_role\|fixture-tenant" apps/web/src` - must print nothing: the service role stays out of app code.

## Notes

- Commit scope: `web` for the `apps/web` changes; `docs` changes in `docs/conditional-docs.md`
  ride with them (multi-path change in one workspace). No `Co-Authored-By` line.
- The integration tests now skip when the service client is unavailable, same as when the stack is
  down; in practice both come from `yarn supabase status -o env`.
- `deleteUser` on an OTP user cascades its `guest`, conversations and messages even on another
  tenant, so the hash stays stable even if a test fails midway, as long as `afterAll` runs.
- The demo host no longer calls `ensure_guest`: that call created a `guest` row for a seeded user
  that no test may delete, which changed the `guest` hash on the first run after every reset. The
  own-unit database refusal is still covered here (fixture owner) and in
  `supabase/tests/own_unit_chat.test.sql`.
- Auth users and tenants are not in the md5 query; this chore deletes those the two files create
  anyway. `auth-errors` and `host-content` still leave auth users (and `host-content` one tenant)
  unless step 6's optional cleanup is done; report it in the PR if not.
- No new dependency, no migration, no dev server, no hosted Supabase command.
