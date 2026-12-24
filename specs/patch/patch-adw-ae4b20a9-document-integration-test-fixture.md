# Patch: Document the web integration test fixture tenant (spec step 7)

## Metadata

adw_id: `ae4b20a9`
review_change_request: `Issue #1: Spec step 7 (Document the exception) is only partly implemented. Missing: the feature doc apps/web/app_docs/integration-test-fixture.md, its entry at the end of the "## apps/web" section of docs/conditional-docs.md, the sentences in the "## Tests" section of apps/web/README.md, and the login.md / guest-messages.md update for the move from the seeded unit (Sea View) to the fixture tenant. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-64-adw-ae4b20a9-sdlc_planner-web-integration-test-data-cleanup.md`
**Issue:** Step 7 of the spec landed only the `apps/web/AGENTS.md` and `apps/web/vitest.config.ts`
parts. The new feature doc listed under New Files does not exist, `docs/conditional-docs.md` has no
entry for it, `apps/web/README.md` `## Tests` does not mention the fixture tenant, and
`apps/web/app_docs/login.md` (Integration bullet in `## Tests and how to run them`, around lines
239-248) and `apps/web/app_docs/guest-messages.md` (`## Testing`, line 111) still describe the
integration tests without the fixture tenant.
**Solution:** Docs-only patch: create the feature doc, index it, add one or two README sentences,
and update the integration bullets of `login.md` and `guest-messages.md`. No code change.

## Files to Modify

Use these files to implement the patch:

- `apps/web/app_docs/integration-test-fixture.md` (new)
- `docs/conditional-docs.md`
- `apps/web/README.md`
- `apps/web/app_docs/login.md`
- `apps/web/app_docs/guest-messages.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Create `apps/web/app_docs/integration-test-fixture.md`

- Title `# Integration test fixture tenant`, then short sections, in the style of the other
  `apps/web/app_docs/*.md` (plain prose and bullets, no em-dashes):
- `## What it is`: `apps/web/tests/integration/fixture-tenant.ts` is test-only and local-only, the
  single file under `apps/web/tests/` that uses the service role key. It reads the key from
  `yarn supabase status -o env` (never from an env file or `process.env`), refuses a non-local API
  URL, never logs the key, and is never imported from `src/`. The code under test keeps using the
  anon key and the user's session. Describe the exports as they exist in the file:
  - `localServiceClient()`: the service client, or `null` when the local stack is not available
    (the tests then skip, as when the stack is down).
  - `createFixtureTenant(service, stack)`: creates a host user (`fixture-host-<uuid>@test.local`,
    email confirmed), a `pro` tenant with that user as `owner` in `tenant_member`, then by the
    owner's own session (the service role may not run the timezone check) a property in
    `Europe/Lisbon` and a `chat_enabled` unit. On any failure it deletes the partial fixture and
    rethrows.
  - `signedInClient(stack, host)`: a client signed in as the fixture host.
  - `trackUser(client)`: returns the id of the signed-in user so a test can record every user it
    creates (OTP guests, new hosts).
  - `deleteFixture(service, { tenantIds, userIds })`: refuses any seeded demo id, deletes the
    tenants, then each auth user, and returns the leftover counts
    `{ guest, conversation, message, tenant }`.
- `## Cascades it relies on`: deleting an auth user cascades `guest.user_id -> auth.users`, then
  `conversation -> guest` and `message -> conversation`, so a guest's conversations and messages go
  even on another tenant (also on a seeded unit). Deleting a tenant cascades its memberships,
  properties, units, conversations and messages. That is why the hashes stay stable even when a
  test fails midway, as long as `afterAll` runs.
- `## Acceptance check`: copy verbatim the read-only md5 query from the Notes of
  `specs/issue-58-adw-527cccb0-sdlc_planner-m2-1-review-follow-ups.md` (the `docker exec
supabase_db_host-issebya psql -U postgres -At -c "select ..."` block with the five md5 columns for
  `unanswered_question`, `conversation`, `message`, `guest` and `kb_document`) in a fenced block.
  Procedure: `yarn supabase start`, `yarn supabase db reset`, run the query, run
  `yarn turbo run test --filter=./apps/web`, run the query, run the tests again, run the query: all
  five hashes identical in the three readings. Note that auth users and tenants are not in the
  query, and that `auth-errors` and `host-content` integration tests may still leave auth users
  (and `host-content` one tenant), as the spec records.
- `## Adding an integration test that writes guest data`: numbered steps matching
  `login.integration.test.ts` and `guest-messages.integration.test.ts`: in `beforeAll` get
  `localServiceClient()` (skip when `null`) and `createFixtureTenant`; chat only on
  `fixture.unitId`, never on a seeded unit; push every user the test signs up with
  `trackUser(client)`; in `afterAll` call `deleteFixture` with the fixture tenant id and every
  tracked user id plus `fixture.host.userId`, and assert
  `expect(leftovers).toEqual({ guest: 0, conversation: 0, message: 0, tenant: 0 })`. Never call
  `ensure_guest` as a seeded user. Never import the fixture from `src/`, never add the service role
  key to `TEST_ENV_KEYS` in `vitest.config.ts`.

### Step 2: Index it in `docs/conditional-docs.md`

- Append at the end of the `## apps/web` section (after the `apps/web/app_docs/host-inbox.md` entry,
  before `## apps/guest-communication-agent`), same format as the neighbours:
  ```
  - `apps/web/app_docs/integration-test-fixture.md`
    - Conditions:
      - When writing an integration test that signs up users or creates guests, conversations or messages
      - When changing `tests/integration/fixture-tenant.ts` or the service role exception for tests
      - When a test run changes the local database hashes
  ```

### Step 3: Add the sentences to `apps/web/README.md` `## Tests`

- After the existing paragraph, add: "The integration tests that chat run on a fixture tenant they
  create and delete themselves (`tests/integration/fixture-tenant.ts`), so a run leaves no rows in
  the local database. See `app_docs/integration-test-fixture.md`."

### Step 4: Update `login.md` and `guest-messages.md`

- `apps/web/app_docs/login.md`, `## Tests and how to run them`, Integration bullet: add that the
  guest flow and the other chat flows run on a fixture tenant created by
  `tests/integration/fixture-tenant.ts` and deleted in `afterAll`, not on the seeded Sea View unit;
  the seed is only read (demo host login). In the "How the integration test finds the stack"
  bullet, replace "It never reads the service role key." with a sentence saying the test code never
  reads it; only `tests/integration/fixture-tenant.ts` reads it from `yarn supabase status -o env`
  to create and delete the fixture (link `integration-test-fixture.md`).
- `apps/web/app_docs/guest-messages.md`, `## Testing`, line 111: extend to
  "`apps/web/tests/integration/guest-messages.integration.test.ts` (against local Supabase; chats on
  a fixture tenant it creates and deletes, not on Sea View, see `integration-test-fixture.md`)."
- `grep -n "Sea View" apps/web/app_docs/login.md apps/web/app_docs/guest-messages.md` and fix any
  remaining sentence that says the integration tests chat on it.
- No em-dashes: `grep -rn $'\xe2\x80\x94' apps/web/app_docs apps/web/README.md docs/conditional-docs.md` prints
  nothing.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` (fix with `yarn prettier --write .` if it fails, then recheck).
- `yarn knip`
- `yarn turbo run lint --filter=./apps/web`
- `ls apps/web/app_docs/integration-test-fixture.md && grep -n "integration-test-fixture.md" docs/conditional-docs.md apps/web/README.md apps/web/app_docs/login.md apps/web/app_docs/guest-messages.md`
- `grep -rn $'\xe2\x80\x94' apps/web/app_docs apps/web/README.md docs/conditional-docs.md` prints nothing.

## Patch Scope

**Lines of code to change:** ~110 (docs only: ~90 new doc, ~20 across four existing files)
**Risk level:** low
**Testing required:** formatting, knip and lint only; no code or schema changes.
