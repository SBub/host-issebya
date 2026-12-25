# Chore: End-to-end tests with Playwright on the local stack

## Metadata

issue_number: `327`
adw_id: `86ff12ce`
issue_json: `{"number":327,"title":"End-to-end tests with Playwright on the local stack"}` (body summarised below; the GitHub issue is authoritative)

## Chore Description

Add a Playwright suite (Chromium only) to `apps/web` that runs the real app against the local
Supabase stack, locally and in a new CI job `e2e`. It uses no paid service and no secret.

- Config from environment variables: `E2E_BASE_URL` (default `http://localhost:3000`), retries 0
  locally and 1 in CI, traces and screenshots kept on failure only.
- Isolation by namespace, not by reset: every run has a run id, and every user, tenant, property
  and unit it creates starts with `e2e-<runId>`. The seeded demo data is never used or changed.
- `yarn workspace web e2e:cleanup --older-than-days 7` deletes old `e2e-` data. It refuses a
  non-local target unless `E2E_ALLOW_CLEANUP=staging`, and never matches a row without the prefix.
- Three flows: host content, guest message and host answer on the Free plan, privacy consent.
- A turbo `e2e` task outside `test`, a CI job with the report as an artifact on failure, and docs.

Out of scope: hosted staging, Vercel previews, Stripe, the model, email delivery, and making `e2e`
a required check.

### Design decisions

Items marked (checked) were tried on the local stack or in a scratch folder while planning.

1. **Users: admin API plus the real login form.** The app has only email OTP login, so a code is
   always needed. The setup creates the user with `auth.admin.createUser({ email, email_confirm: true })`.
   The test types the email in `/login` and presses "Send code", then reads a code with
   `auth.admin.generateLink({ type: "magiclink", email })` (`properties.email_otp`, 6 digits) and
   types it. Asking for the link after "Send code" replaces the emailed code, and
   `verifyOtp({ type: "email" })` accepts it (checked). No mailbox is read, so the same code works on
   a staging without Mailpit.
2. **Service role key only for users and cleanup.** Tenant, property and unit of flow 2 are made with
   the host's own session: `create_tenant`, then inserts into `property` and `property_unit` (checked;
   the new tenant is on `free`).
3. **The suite runs a production build, never a dev server.** For a local base URL, Playwright's
   `webServer` runs `yarn build && yarn start` on the port of `E2E_BASE_URL`. For a non-local base URL
   there is no `webServer`. `reuseExistingServer` is `false`: port 3000 may belong to another project,
   and testing the wrong app must fail loudly.
4. **The web server env is explicit.** `next build` and `next start` load `.env.production`, but a
   variable already set, even to `""`, wins over the file (checked in `@next/env`). So every variable
   of `apps/web/.env.example` is set by the config: real local values, or `""`. A production value can
   then never reach the suite.
5. **No event reaches a running agent.** Saving a knowledge base entry sends `kb/changed`, and an agent
   started by `yarn dev` would pay for an embedding. `INNGEST_DEV=http://127.0.0.1:9` makes the send
   fail in about 2 seconds (checked), and the app already swallows that failure. No flow needs a
   background job, so CI starts neither Inngest nor the agent.
6. **Analytics is on with a fake key and an unreachable host**, because `/privacy` shows the choice only
   with a key. Nothing is sent.

## Relevant Files

Use these files to resolve the chore:

- `README.md` - test layers table, "Gates", "Not covered yet" and "Automated tests" need the new layer.
- `AGENTS.md`, `.adw/project.md` - repo rules; the profile says "E2E: none yet" and must change here.
- `docs/conditional-docs.md` - index; needs an entry for the new doc.
- `apps/web/AGENTS.md` - names the only allowed uses of the service role key; two more are added.
- `apps/web/README.md` - its Tests section gets a short mention.
- `apps/web/app_docs/login.md`, `integration-test-fixture.md`, `host-inbox.md`, `guest-messages.md`,
  `analytics.md` - matching index entries: the OTP flow, fixture rules, inbox, chat and consent.
- `apps/web/package.json`, `turbo.json`, `knip.json`, `apps/web/eslint.config.mjs`, `.gitignore`,
  `.prettierignore` - scripts, task, dead-code config and ignores.
- `apps/web/scripts/local-supabase-env.ts` - `readSupabaseStatusEnv` and `isLocalUrl`, reused.
- `apps/web/scripts/admin-set-plan.ts`, `admin-set-plan-args.ts` - pattern for a CLI script.
- `apps/web/tests/integration/fixture-tenant.ts`, `local-supabase.ts` - `createFixtureTenant`,
  `cleanupFixture`, `localServiceClient`, `skipOrFail`, used by the cleanup's integration test.
- `apps/web/.env.example` - the list of variables the web server env must cover.
- `apps/web/src/app/login/login-form.tsx`, `host/start/list-property-form.tsx`,
  `dashboard/{page,property-form,unit-form,kb-form,kb-entry-list,inbox-badge}.tsx`,
  `dashboard/inbox/{answer-form,inbox-thread}.tsx`, `stay/[unitId]/stay-chat-panel.tsx`,
  `chats/message-composer.tsx`, `analytics/consent-buttons.tsx`, `privacy/page.tsx` - the accessible
  names the flows use. Read only: no file under `src/` changes.
- `.github/workflows/ci.yml` (job `db` is the model), `.github/actions/supabase-start/action.yml`
  (start script plus the image cache of #316), `scripts/ci-export-supabase-env.sh`.

### New Files

- `apps/web/playwright.config.ts`
- `apps/web/e2e/support/target.ts` - resolves base URL, Supabase URL and keys.
- `apps/web/e2e/support/web-server-env.ts` - the explicit env of the local web server.
- `apps/web/e2e/support/namespace.ts` - run id and names.
- `apps/web/e2e/support/accounts.ts` - users, login, host setup.
- `apps/web/e2e/host-content.spec.ts`, `guest-message.spec.ts`, `privacy-consent.spec.ts`
- `apps/web/scripts/e2e-cleanup.ts` (CLI), `e2e-cleanup-args.ts` (arguments and target guard),
  `e2e-cleanup-core.ts` (selection and deletion)
- `apps/web/scripts/e2e-cleanup.unit.test.ts`
- `apps/web/tests/e2e-support.unit.test.ts`
- `apps/web/tests/integration/e2e-cleanup.integration.test.ts`
- `apps/web/app_docs/e2e.md`

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Add Playwright and the scripts

- `yarn workspace web add -D @playwright/test`, then
  `yarn workspace web playwright install chromium`.
- `apps/web/package.json` scripts: `"e2e": "playwright test"` and
  `"e2e:cleanup": "tsx scripts/e2e-cleanup.ts"`.
- Root `.gitignore` and `.prettierignore`: `apps/web/test-results/` and `apps/web/playwright-report/`.
- `apps/web/eslint.config.mjs`: a config object with only
  `ignores: ["playwright-report/**", "test-results/**"]`. ESLint does not read `.gitignore`, and the
  report contains bundled JavaScript.
- `knip.json`, `apps/web`: add `e2e/**/*.ts` to `project`. knip's Playwright plugin finds the config and
  the specs; add an entry only if `yarn knip` asks for it.
- `turbo.json`: a task `web#e2e` with `"cache": false`, `"outputs": []` and `passThroughEnv`: `CI`,
  `E2E_BASE_URL`, `E2E_RUN_ID`, `E2E_SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`,
  `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `PLAYWRIGHT_BROWSERS_PATH`. Do not make `test` depend on it.

### 2. Resolve the target (`e2e/support/target.ts`)

- A pure function takes the env and the local status and returns
  `{ baseUrl, local, supabaseUrl, anonKey, serviceRoleKey }` or throws a clear message:
  - `baseUrl`: `E2E_BASE_URL`, else `http://localhost:3000`, reduced to its origin. `local` is `isLocalUrl`.
  - Supabase values: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (the names the app and
    `ci-export-supabase-env.sh` use) and `E2E_SUPABASE_SERVICE_ROLE_KEY`.
  - Missing values come from `readSupabaseStatusEnv()` only when the base URL is local and the Supabase
    URL is unset or local. If the stack is down, say `yarn supabase start`.
  - Refuse a local app with a non-local Supabase URL, and the reverse.
- An async wrapper calls the status command only when a value is missing, then stores the three values
  in `process.env`, so Playwright's workers inherit them and do not run the command again.
- Never log a key.

### 3. Web server env (`e2e/support/web-server-env.ts`)

- A pure function returns the env for `webServer`:
  - `PORT` (port of the base URL), `WEB_APP_URL` (base URL), `NEXT_PUBLIC_SUPABASE_URL`,
    `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
  - `NEXT_PUBLIC_POSTHOG_KEY=phc_e2e`, `NEXT_PUBLIC_POSTHOG_HOST=http://127.0.0.1:9`.
  - `INNGEST_DEV=http://127.0.0.1:9`, `INNGEST_EVENT_KEY=""`, `INNGEST_BASE_URL=""`.
  - `BOOKINGS_ENABLED=false`, and every `STRIPE_*` variable of `.env.example` as `""`.
  - `E2E_SUPABASE_SERVICE_ROLE_KEY=""`: Playwright merges `process.env` into the web server's env, and
    the web app must never see the service role key.

### 4. Namespace (`e2e/support/namespace.ts`)

- `E2E_PREFIX = "e2e-"`. The run id is lowercase letters and digits only (time in base 36 plus a few
  random characters), validated when it comes from `E2E_RUN_ID`.
- The config sets `process.env.E2E_RUN_ID ??= newRunId()` once; workers inherit it (checked).
- `namesFor(runId, scope, retry)` returns `e2e-<runId>-<scope>[-r<retry>]` plus a suffix: emails
  `...-host@example.test` and `...-guest@example.test`, and tenant, property and unit names. The retry
  number gives a CI retry fresh data, because one login can own only one tenant.
- Use short scopes (`content`, `message`) so names stay readable.

### 5. Playwright config (`playwright.config.ts`)

- Top-level `await` for the target (the package is ESM; checked with Playwright 1.62).
- `testDir: "./e2e"`, `forbidOnly: !!process.env.CI`, `retries: process.env.CI ? 1 : 0`, one project
  with `devices["Desktop Chrome"]`, `use: { baseURL, trace: "retain-on-failure", screenshot: "only-on-failure" }`.
- `reporter`: `list` plus `html` with `open: "never"`.
- `webServer` only when the target is local: command `yarn build && yarn start`, `url` the base URL,
  `reuseExistingServer: false`, `timeout: 300_000`, `stdout: "pipe"`, `env` from step 3.
- Keep Playwright's default parallelism: files run in parallel locally and the names never collide.

### 6. Accounts (`e2e/support/accounts.ts`)

- `createUser(email)`: refuse an email without `e2e-` or outside `@example.test`; admin `createUser`.
- `login(page, email)`: on the login page fill "Email", press "Send code", wait for the "Code" field,
  get the code with `generateLink`, fill it, press "Log in". The caller asserts the page it lands on.
- `createHostWithUnit(names)`: create the user, open its session with an anon client and
  `generateLink` + `verifyOtp`, call `create_tenant`, insert one property (`Europe/Lisbon`) and one unit
  with `chat_enabled: true`. Return the unit id and names.
- `declineAnalytics(context)`: add the cookie `analytics_consent=denied` for the base URL. The consent
  banner is fixed at the bottom left and could cover a form button. Flows 1 and 2 call it.
- Plain functions, not `test.extend` fixtures: the React hooks lint rule reports a fixture's `use()`.

### 7. The flows

Use only `getByRole`, `getByLabel` and `getByText`, with `exact: true` where a label such as "Name" is
part of another. No CSS class and no `waitForTimeout`. The first click after a full page load can happen
before hydration, so wrap such a click and its visible result in `expect(...).toPass()`.

- `host-content.spec.ts`: create the user; log in at `/login`; "List your property" with "Business
  name"; "Add property" and "Create property"; "Add unit", fill Name, Max guests and Nightly price,
  "Create unit"; the unit page shows the name; back to the property; "Add entry", fill Title and Text,
  "Create entry"; the entry's link is in the list. Then press "Delete" and expect "No entries yet.":
  otherwise the hourly sweeper of an agent running on the same machine would pay to embed the entry.
- `guest-message.spec.ts`: `createHostWithUnit`, a guest user, and two browser contexts.
  1. The guest opens `/stay/<unitId>`, presses "Chat with us", logs in, returns to the unit page, opens
     the dialog `Chat about <unit>`, fills "Message" and presses "Send". The note "Your message was sent
     to the host." is visible.
  2. The host logs in and opens `/dashboard/inbox`. The row of the unit shows "Needs your answer", the
     thread shows the message, and `getByLabel("1 conversation waiting")` is visible.
  3. The host unticks "Teach the assistant this answer" (no knowledge base entry, no event), fills "Your
     reply to the guest" and presses "Send answer". The badge disappears.
  4. Without a reload, the guest's dialog shows the answer, labelled "Host". This also proves Realtime.
- `privacy-consent.spec.ts`: logged out, open `/privacy`. The banner has an "Accept" button too, so work
  inside the region "Your choice": press "Accept", expect "Saved. You accepted analytics."; reload, expect
  "You accepted analytics.", "Accept" disabled and no "Analytics consent" region.

### 8. Cleanup script

- `e2e-cleanup-args.ts` (pure): parse `--older-than-days <n>` (required, whole number, 0 or more; 0 means
  all e2e data, also of a run in progress) and the target guard: allowed when the URL is local, or when
  `E2E_ALLOW_CLEANUP` is exactly `staging`. Anything else refuses before a client is created.
- `e2e-cleanup-core.ts`: `cleanupE2e(service, { cutoff, prefix = "e2e-" })`.
  - Throw unless `prefix` starts with `e2e-`. The tests pass a longer prefix, so they never delete the data
    of an e2e run on the same database.
  - Tenants: `name like '<prefix>%'` and `created_at < cutoff`, read in pages, and checked again in code
    with `startsWith` before the delete by id. Deleting a tenant cascades its data.
  - Then users: list all pages first, then keep emails that start with the prefix and end with
    `@example.test`, created before the cutoff. Skip and report a user who is still a member of any tenant,
    so no tenant loses its owner.
  - One failing user does not stop the others. Return the deleted and skipped counts and the errors.
- `e2e-cleanup.ts`: target from `NEXT_PUBLIC_SUPABASE_URL` and `E2E_SUPABASE_SERVICE_ROLE_KEY` when both are
  set, else from the local status; a single one of them is an error. Print counts only, never a key or an
  email. Exit code 1 on a refusal or any error.

### 9. Unit and integration tests

- `scripts/e2e-cleanup.unit.test.ts`: arguments (missing, negative, fraction, text, unknown flag) and the
  guard (local allowed; hosted refused; hosted with `staging` allowed; other values refused; a bad URL
  refused).
- `tests/e2e-support.unit.test.ts`: target resolution (defaults, mixed local and hosted refused, no local
  fallback for a remote base URL), run id and names, and the web server env. Read `.env.example` and assert
  that every variable in it is a key of the env, so a new variable cannot be forgotten.
- `tests/integration/e2e-cleanup.integration.test.ts`: follow `integration-test-fixture.md` (`skipOrFail`,
  `cleanupFixture` in `afterAll`). Use the prefix `e2e-cleanuptest<random>-` and create:
  - a tenant with that prefix and `created_at` moved to the past (the service role may update it; checked),
    with a property, a unit and a member user;
  - a second prefixed tenant that is recent;
  - a `createFixtureTenant`, plus an old tenant and an old user whose names only contain the prefix
    (`not-e2e-...`).
  - A user's `created_at` cannot be set through the admin API, so test the users with a cutoff after their
    creation, in a second call.
  - Assert: the first call deletes only the old prefixed tenant; the second also deletes the recent tenant
    and the prefixed users; the fixture tenant, its unit and host, and the decoys are still there; a prefix
    without `e2e-` throws.

### 10. CI job `e2e` in `.github/workflows/ci.yml`

- `runs-on: ubuntu-latest`, `timeout-minutes: 20`, `permissions: contents: read`, no secrets. A separate job,
  so it runs in parallel with `check` and `db`.
- Steps, copied from `db` where they exist: checkout, Supabase CLI 2.116.0, signing key, the
  `./.github/actions/supabase-start` action (it runs `ci-start-supabase.sh` and reuses the image cache; a
  fresh start already applies migrations and seed, so no `db reset`), Corepack, Node 24, `yarn install
--immutable`, `scripts/ci-export-supabase-env.sh`.
- `yarn workspace web playwright install --with-deps chromium`.
- `yarn turbo run e2e --filter=./apps/web`. The service role key is read from `supabase status` at run
  time; do not add it to `ci-export-supabase-env.sh`.
- On failure, `actions/upload-artifact@v4` with `apps/web/playwright-report/` and `apps/web/test-results/`,
  `retention-days: 7`, `if-no-files-found: ignore`.
- Update the "CI RUNNER ONLY" header of `ci-export-supabase-env.sh` to name the job. Do not edit
  `ci-start-supabase.sh`: the image cache key hashes it.

### 11. Documentation and rules

- `apps/web/app_docs/e2e.md`: how to run locally (browser install, stack, port), the env variables, how users
  are created and why, the namespacing rule, the cleanup, what the web server env blocks, the CI job and its
  artifact, and how to add a flow. State that a run leaves its data until the cleanup, and that on a remote
  target "Send code" sends a real email to `example.test` (for the staging issue to solve).
- `README.md`: a row "End-to-end tests" in the layers table, the "Gates" text (runs in CI, not required yet),
  remove "no browser end-to-end tests run in CI" from "Not covered yet", and a row for `yarn workspace web e2e`
  under "Automated tests". `apps/web/README.md`: two lines in Tests that link to the doc.
- `apps/web/AGENTS.md`: add `e2e/support/` and `scripts/e2e-cleanup*.ts` to the service role exceptions
  (never imported from `src/`), and the rules: names through `namesFor`, never seeded data, roles and labels
  only, no fixed sleeps.
- `.adw/project.md`, keeping the nine headings:
  - Tests: replace "E2E: none yet." with the command below, run last, after the database steps.
  - Install: `yarn workspace web playwright install chromium`.
  - Workspaces and Ports: the `web` dev server is still never started; the suite starts its own production
    build on this run's `PORT`.
  - Protected: the new service role exceptions; never run `e2e:cleanup` with `E2E_ALLOW_CLEANUP`.
  - Review: drop "until E2E is added"; the reviewer also reads the E2E result.
- `docs/conditional-docs.md`: an entry for `apps/web/app_docs/e2e.md` at the end of the `apps/web` section
  (adding or changing a flow; changing the `e2e` job or its env; changing `e2e:cleanup`; changing a label or
  role that a flow uses).

### 12. Validate

- Run every command under `Validation Commands`.
- Break one expectation in a spec, check that the run fails and writes a trace and a screenshot, then undo it.
- After the pull request is open, check that the `e2e` job is green. Until then, report that acceptance point
  as not verified.

## Test Coverage

- E2E (new layer, `apps/web/e2e/*.spec.ts`): the three flows. They catch what nothing catches today: a broken
  link between pages, server actions, session cookies, RLS and Realtime in the built app.
- Integration, `e2e-cleanup.integration.test.ts`: catches a cleanup that deletes rows without the `e2e-`
  prefix, or recent rows.
- Unit, `e2e-cleanup.unit.test.ts`: catches a cleanup that runs on a hosted target without the opt-in.
- Unit, `e2e-support.unit.test.ts`: catches a variable of `.env.example` missing from the web server env, and
  a run that mixes a local app with a hosted database.
- No test for the CI job, turbo task and docs: configuration and text, proved by running them.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

The first five do not depend on each other and can run at the same time. Run the rest one after another: the
build and the E2E suite both write `apps/web/.next`, and the reset changes the database under the tests.

- `yarn turbo run typecheck --filter=./apps/web` - types, including the config and the specs
- `yarn turbo run lint --filter=./apps/web` - ESLint
- `yarn prettier --check .` - formatting
- `yarn knip` - dead code and unused dependencies
- `yarn check:em-dash` - house rule (tracked files only, so stage new files first)
- `yarn supabase start` - the local stack (reuses a running one)
- `yarn supabase db reset` - rebuilds the local database, as the profile's Tests section asks
- `yarn supabase test db` - pgTAP
- `REQUIRE_LOCAL_STACK=1 yarn turbo run test --filter=./apps/web` - unit and integration tests; a skipped
  cleanup test fails
- `yarn turbo run build --filter=./apps/web` - production build without the E2E env
- `set -a; . ./.ports.env; set +a; E2E_BASE_URL="http://localhost:$PORT" yarn workspace web e2e` - the suite on
  this run's port
- The same command again without a reset - proves the namespacing
- `yarn workspace web e2e:cleanup --older-than-days 7` - runs, and deletes nothing from today
- `NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co E2E_SUPABASE_SERVICE_ROLE_KEY=x yarn workspace web e2e:cleanup --older-than-days 7`
  - must refuse with exit code 1 (this one is expected to fail; it makes no request)
- `actionlint .github/workflows/ci.yml` - the workflow, when actionlint is installed

## Notes

- New dependency: `@playwright/test` (dev only) in `apps/web`. Installing it downloads no browser.
- The default port 3000 comes from the issue. ADW runs use `PORT` from `.ports.env`; never write that file.
- The suite logs in four times per run. The local stack allows 30 code checks per 5 minutes and per address;
  a much larger suite should reuse sessions (`storageState`).
- The "release design" the issue cites is not in this repository; its Q1 rule is taken from the issue text.
- Commits: `chore(web): ...`, no `Co-Authored-By` trailer.
