# Chore: Decouple the integration tests from mutable demo data

## Metadata

issue_number: `265`
adw_id: `1ad89b94`
issue_json: `{"number":265,"title":"tech debt: login integration test fails whenever the local demo host is upgraded to Pro","body":"## Goal\n\n`apps/web/tests/integration/login.integration.test.ts`reads the seeded demo tenant and expects plan`free`. The local database is shared with manual testing, and upgrading the demo host to Pro through Stripe test Checkout (a normal manual test) makes this test fail. The pre-push hook then blocks every push, including ADW runs that did not touch billing.\n\n## Do\n\n1. Make the login integration test independent of the demo tenant's current plan: either assert only what login itself guarantees (the member lands on the dashboard of their tenant, the tenant name and id match), or create its own fixture tenant through the existing integration test fixture (`apps/web/app_docs/integration-test-fixture.md`) and assert the plan of that fixture.\n2. Check the other integration tests for the same dependency on mutable demo data (plan, `chat_enabled`, bookings switch) and fix them the same way.\n3. Note the rule in `apps/web/app_docs/integration-test-fixture.md`: integration tests never assert values a person can change by using the app locally.\n\n## Rules\n\n- No change to `supabase/seed.sql` values.\n- No em-dashes. Never touch a hosted Supabase project.\n"}`

## Chore Description

The local Supabase database is shared by manual testing and the integration tests, and the pre-push
hook runs those tests. `login.integration.test.ts` expects the seeded "Demo Host" tenant to be on
plan `free`, so a manual upgrade to Pro breaks every push.

The same file has three more dependencies on demo data a person can change in the app:

| Where in `login.integration.test.ts`               | Depends on                    | How a person changes it                            |
| -------------------------------------------------- | ----------------------------- | -------------------------------------------------- |
| "lets the seeded demo host log in..."              | Demo Host plan is `free`      | Stripe test Checkout, `admin:set-plan`             |
| "isolates tenants and guests...", last refusal     | Garden Apartment refuses chat | turning its chat toggle on while the tenant is Pro |
| "lets the seeded demo host log in...", `isOwnUnit` | Sea View Apartment exists     | deleting the unit in the dashboard                 |
| `requireDemoSeed`, called by both tests            | Sea View Apartment exists     | deleting the unit in the dashboard                 |

Use the issue's second option: the test logs in by OTP as the host of the fixture tenant the file
already creates, and asserts that tenant's id, name and plan. The chat refusal moves to a chat-off
unit of the same pro tenant. That is also a stronger check: today the seeded tenant is `free`, so
the refusal could come from the plan instead of the chat switch.

### Audit of the other integration tests

| Test files                                                         | Result                                                                                                                                                                        |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`: `billing`, `booking`, `guest-messages`, `platform-fee` | Fixture tenants only. No change.                                                                                                                                              |
| `apps/web`: `price-periods`, `unit-photos`                         | Tenants the tests create themselves. No change.                                                                                                                               |
| `apps/web`: `auth-errors`                                          | Uses `DEMO_SEED.chatUnitId` only as text in a URL path; no row is read. No change.                                                                                            |
| `apps/web`: `host-content`                                         | Logs in as the seeded host B and checks that B still sees its own property. It reads no plan, `chat_enabled` or name, and the app has no way to delete a property. No change. |
| `apps/guest-communication-agent`: all 14 files                     | No seeded id and no demo name. They use tenants they create themselves. No change.                                                                                            |
| Bookings switch (`platform_setting.bookings_enabled`)              | `booking` and `platform-fee` set it to true in `beforeAll` and restore it, so neither depends on the value a person left. See Notes for a separate race.                      |

## Relevant Files

Use these files to resolve the chore:

- `AGENTS.md`, `.adw/project.md`: repository rules, protected actions and commands.
- `docs/conditional-docs.md`: the `integration-test-fixture.md` entry matches this task; it gets one new condition.
- `apps/web/AGENTS.md`: integration test rules; gets the new rule in one bullet.
- `apps/web/tests/integration/login.integration.test.ts`: the test to fix.
- `apps/web/tests/integration/fixture-tenant.ts`: creates the fixture tenant; it must expose the tenant name.
- `apps/web/tests/integration/demo-seed.ts`: seeded ids, still used by `auth-errors`, `host-content` and `fixture-tenant.ts`. Drop the two fields that become unused.
- `apps/web/tests/integration/local-supabase.ts`: `loginWithOtp`, used as is.
- `apps/web/src/lib/profiles.ts`, `apps/web/src/lib/routes.ts`: `loadMemberTenants`, `isOwnUnit`, `hostHomePath`, the code under test. Read only.
- `apps/web/app_docs/integration-test-fixture.md`: where the issue asks for the rule.
- `apps/web/app_docs/login.md`: its Tests section describes the seeded demo host login and the missing-seed failure, both of which go away.
- `supabase/seed.sql`: context only. Do not change it.

### New Files

None.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Expose the fixture tenant's name

In `apps/web/tests/integration/fixture-tenant.ts`:

- Add `tenantName: string` to `FixtureTenant`.
- In `createFixtureTenant`, generate the tenant id first, then set `tenantName` to `Fixture <first 8 characters of the id>`, the value `populate` uses today.
- In `populate`, insert `fixture.tenantName` instead of building the name again. Keep `short` for the property and unit names.
- Leave the agent app's own `fixture-tenant.ts` alone.

### 2. Move the chat-off refusal to the fixture tenant

In the test "isolates tenants and guests through the real API and session":

- Replace the `DEMO_SEED.noChatUnitId` block. Sign in with `signedInClient(env, fixture.host)` and insert a second unit into `property_unit` with `tenant_id: fixture.tenantId`, `property_id: fixture.propertyId`, `type: "room"`, a name such as "Fixture Room Without Chat", `max_guests`, `nightly_price_cents`, `currency` and `chat_enabled: false`. Send no `id`: it is not in the member INSERT grant. Select the `id` back and assert no error.
- As guest 1, call `ensure_conversation` on that unit. Assert code `42501` and message `chat is not available for this unit`, which tells it apart from the own-property refusal that shares the code.
- Update the comment: the tenant is pro, so only the chat switch refuses.
- Remove the `requireDemoSeed(env)` call from this test.
- Deleting the fixture tenant cascades the new unit, so cleanup does not change.

### 3. Log in as the fixture host instead of the demo host

In the test "lets the seeded demo host log in and refuses a host a chat on their own unit":

- Rename it to "logs a host in to their own tenant and refuses them a chat on their own unit".
- Log in with `loginWithOtp(env, fixture.host.email)`. Keep the OTP login: this test proves that an existing, confirmed user can log in with a code.
- Assert the user id is `fixture.host.userId`.
- Assert `loadMemberTenants` returns exactly `[{ id: fixture.tenantId, name: fixture.tenantName, plan: "pro" }]`, and `hostHomePath(tenants.length)` is `/dashboard`.
- Assert `isOwnUnit(host, fixture.unitId)` is true, and keep the `stayChatView` and `OWN_PROPERTY_TEXT` assertions.
- Use this same client for the `ensure_guest` and `ensure_conversation` refusal, replacing the separate `signedInClient` login there. Update the comments that mention the demo host.
- Leave the second half (a guest on the fixture unit) unchanged.

### 4. Remove what is no longer used

- In `login.integration.test.ts`, delete `requireDemoSeed` and the `DEMO_SEED` import. Keep `anonClient` (the anon guest check uses it) and `signedInClient` (step 2 uses it). Update the comment at the top of the `describe` block.
- In `demo-seed.ts`, delete `hostEmail` and `noChatUnitId` after confirming with a search under `apps/web` that nothing else reads them. Keep every other field.

### 5. Write the rule down

- `apps/web/app_docs/integration-test-fixture.md`:
  - Add a section "Never assert mutable demo data". The rule: integration tests never assert values a person can change by using the app locally. Name the examples: a seeded tenant's plan or name, a unit's `chat_enabled`, prices or existence, and the bookings switch. Give the reason: the local database is shared with manual testing and the pre-push hook runs these tests. Say what to do instead: create a fixture tenant and assert its values; for the platform-wide bookings switch, set it with `setBookingsEnabled` and restore it. Say what stays allowed: the fixed seeded ids, and logging in as a seeded user to check isolation.
  - Add this plan to the Specifications list.
  - Add `tenantName` to the documented return value of `createFixtureTenant`.
- `apps/web/AGENTS.md`: add one bullet beside the fixture tenant rule, stating the rule and linking to the doc.
- `apps/web/app_docs/login.md`, "Tests and how to run them": the host login now runs on the fixture tenant and the file reads no seeded row. Remove the sentence saying the test fails and asks for `yarn supabase db reset` when the demo seed is missing, and the mention of `demo-seed.ts` as a helper of this test.
- `docs/conditional-docs.md`: add to the `integration-test-fixture.md` entry the condition "When an integration test reads or asserts seeded demo data (plan, `chat_enabled`, bookings switch)".

### 6. Prove the fix with the demo host on Pro

Local database only. It is shared with manual testing, so leave it as you found it.

- Run `yarn supabase start`. Do not reset the database: `supabase/` does not change here, and a reset would wipe someone's manual test data.
- Read the Demo Host's current plan with the read-only query in Validation Commands and note it.
- Set it to `pro` with `admin:set-plan`, run the web tests and confirm that `login.integration.test.ts` ran (not skipped) and passed.
- Set it to `free` and run them again, with the same expectation.
- Set it back to the plan you noted, even if a run failed. If `admin:set-plan` warns about an active Stripe subscription, restoring the noted plan is still correct.

### 7. Run the validation commands

- Run every command in `Validation Commands` and fix any failure without weakening a test or a rule.

## Test Coverage

No new test file: the change is to existing tests, all in the `*.integration.test.ts` layer (Vitest against the local Supabase).

- `login.integration.test.ts`, "logs a host in to their own tenant...": still catches a broken OTP login for an existing user, a wrong tenant list and a wrong landing path, and no longer fails when the demo host is upgraded. The run with the demo host on Pro in step 6 fails without this change and passes with it.
- `login.integration.test.ts`, "isolates tenants and guests...": now catches `ensure_conversation` ignoring `chat_enabled` on a pro tenant. Nothing in the web integration tests catches that today, because the seeded unit it used belongs to a free tenant.
- No test for the `tenantName` field: the login test asserts it against the database.
- No E2E spec, journey or screenshots: no user-visible flow changes, and the profile has no E2E suite.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web`: the new fixture field and the removed seed fields are consistent.
- `yarn turbo run lint --filter=./apps/web`: no unused import or helper is left in the test.
- `yarn prettier --check .`: formatting, including the docs and this plan.
- `yarn knip`: no dead export or file.
- `yarn check:em-dash`: no em-dash in a tracked file. Stage new files first, since it checks tracked files only.
- `yarn supabase start`: the integration tests skip without the local stack.
- `docker exec supabase_db_host-issebya psql -U postgres -At -c "select plan from public.tenant where id = '5eed0000-0000-4000-8000-000000000001'"`: the plan to restore at the end (read only).
- `yarn workspace web admin:set-plan --tenant 5eed0000-0000-4000-8000-000000000001 --plan pro`: reproduces the reported state (local only).
- `REQUIRE_LOCAL_STACK=1 yarn turbo run test --filter=./apps/web`: all web tests pass with the demo host on Pro; the flag turns a skip into a failure.
- `yarn workspace web admin:set-plan --tenant 5eed0000-0000-4000-8000-000000000001 --plan free`: the other state.
- `REQUIRE_LOCAL_STACK=1 yarn turbo run test --filter=./apps/web`: all web tests pass with the demo host on Free.
- `yarn workspace web admin:set-plan --tenant 5eed0000-0000-4000-8000-000000000001 --plan <the plan noted above>`: restores the shared database.
- `yarn turbo run build --filter=./apps/web`: the app still builds.
- `git diff --stat origin/develop -- supabase/`: prints nothing, so the seed and the migrations are untouched.

The pgTAP suite is not needed for this change, because nothing under `supabase/` changes. If the test phase runs it anyway under the profile's rule, its `db reset` returns the demo host to `free`.

## Notes

- Seeded users are still covered: `host-content.integration.test.ts` logs in by OTP as the seeded host B, so a seed that breaks login is still caught.
- Found in the audit, not part of this chore: `booking.integration.test.ts` and `platform-fee.integration.test.ts` both save, set and restore the one platform-wide `bookings_enabled` row, and Vitest runs test files in parallel by default. If one file restores `false` while the other is still running, the other can fail with bookings disabled; if the second file saved `true`, the switch can be left on. This comes from reading the code and was not reproduced. It is a race between two tests, not a dependency on demo data, so it deserves its own issue. If a validation run fails with bookings disabled, suspect this first.
- `apps/web/app_docs/login.md` also says the seeded Demo Host is on plan `pro`, while `supabase/seed.sql` says `free`. That table was already out of date. Correct the two mentions (the table and click-through step 3) while editing the file, and note in step 4 that the chat appears only after an upgrade to Pro.
- Commit scope is `web`, for example `test(web): decouple login integration test from demo data`. No `Co-Authored-By` line.
