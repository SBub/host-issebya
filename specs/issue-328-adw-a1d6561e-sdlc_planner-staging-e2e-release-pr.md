# Chore: Staging end-to-end run on release PRs (hosted staging, free)

## Metadata

issue_number: `328`
adw_id: `a1d6561e`
issue_json:

```json
{
  "number": 328,
  "title": "Staging end-to-end run on release PRs (hosted staging, free)",
  "body": "Blocked by #327\n\n## Why\n\nThe owner decided (2026-12-25, release design Q1 and Q2) to run the end-to-end suite before every release against a **hosted staging** that looks like production: its own Supabase project kept between runs (migrations applied on top, like production), the app deployed as a Vercel preview, background jobs on an Inngest Cloud branch environment. It must stay free. Nightly runs stay off until the product has real users.\n\nThe owner has created the staging Supabase project and will set the secrets by hand. ADW cannot reach staging, so this issue builds the workflow and the docs, and the workflow must **skip with a clear notice when its secrets are missing** instead of failing.\n\n## Scope\n\n- New workflow `.github/workflows/staging-e2e.yml`:\n  - Triggers: pull requests into `main` (the release PR), and `workflow_dispatch`. Add a `schedule` block **commented out** with a note \"turn on when the product has real users\" (owner's decision).\n  - Job `staging-migrate`: applies migrations to staging with `supabase db push --db-url \"$STAGING_SUPABASE_DB_URL\" --yes`, using `scripts/mask-db-url.sh` the same way `migrations.yml` does. Concurrency group `staging-db`, no cancel in progress. Read the secret only through `env`, never echo it.\n  - Job `staging-e2e` (needs `staging-migrate`): waits for the Vercel preview deployment of the PR's head commit to be ready (use the GitHub deployments or deployment_status API for the commit, with a timeout of 15 minutes), then runs the Playwright suite from #327 with `E2E_BASE_URL` set to that preview URL. Sends the `x-vercel-protection-bypass` header from the `VERCEL_AUTOMATION_BYPASS_SECRET` secret so Vercel's deployment protection does not block the browser. Uploads the report on failure.\n  - Job `staging-cleanup`: after the e2e job (always), runs the cleanup script from #327 against staging with `E2E_ALLOW_CLEANUP=staging --older-than-days 7`.\n  - If `STAGING_SUPABASE_DB_URL` or the e2e secrets are not set, every job prints one line saying which secret is missing and exits successfully.\n- Do not add it to the branch rulesets (the owner does that after it has run green).\n- Docs: `docs/staging.md` (or the existing docs folder), a checklist for the owner with exact places to click, for:\n  1. GitHub secrets: `STAGING_SUPABASE_DB_URL` (session pooler URL, password URL-encoded), the staging Supabase URL and keys the suite needs, `VERCEL_AUTOMATION_BYPASS_SECRET`.\n  2. Vercel, both projects: Settings, Environment Variables, the **Preview** environment pointed at the staging Supabase project (URL, publishable key, secret key, agent JWT key), so previews never touch production data. List every variable the apps read and which value it takes on Preview.\n  3. Vercel: Deployment Protection, \"Protection Bypass for Automation\", generate the secret.\n  4. Inngest: the branch environment created by the Vercel integration for previews; how to check it synced.\n  5. Supabase staging: Auth URL configuration (site URL and redirect URLs for `*.vercel.app` previews), the agent JWT signing key import (same steps as production), the platform setting that turns bookings on.\n  6. Stripe: staging uses the Stripe **test mode** keys (free); a separate test webhook endpoint for the preview URL is set up in the Stripe issue, not here.\n- Update `project` docs that describe the release flow (README release section, `supabase/app_docs/backward-compatible-migrations.md` if it describes the stages) with where staging e2e sits: PR into develop runs `check`, `db`, `e2e` (local); the release PR into main adds `staging-e2e`; the merge runs `migrate` and the deploy.\n\n## Out of scope\n\nStripe flows (separate issue), the production smoke test, turning the nightly schedule on.\n\n## Acceptance\n\n- `actionlint` (or the repo's workflow lint) passes on the new workflow.\n- On this issue's own pull request the workflow is not triggered (it targets `main`); a dry run with `act` or a unit test of the \"missing secret\" branch shows the skip message and exit 0.\n- `docs/staging.md` lists every environment variable the two apps read, with its Preview value source.\n- Typecheck, lint, knip and all tests pass.\n"
}
```

## Chore Description

Before every release, the Playwright suite of #327 must run against a hosted staging: its own
Supabase project (kept between runs, migrations applied on top), the Vercel preview of the release
branch, and an Inngest branch environment. This issue builds the workflow
`.github/workflows/staging-e2e.yml`, makes the suite able to run against that target, and writes the
owner's checklist `docs/staging.md`. ADW cannot reach staging, so nothing here is run against it.
While the owner has not set the secrets, every job prints one line naming the missing ones and passes.

Research on 2026-12-25 found five facts that shape the work. Do not "simplify" them away.

1. **GitHub has no Deployment objects for this repository.** `GET /repos/SBub/host-issebya/deployments`
   returns `[]`. Vercel writes only commit statuses: context `Vercel <dash> host-issebya-web`, state,
   description, and a `target_url` of the form `https://vercel.com/<scope>/<project>/<id>` (the
   dashboard page, not the preview). So the wait polls the **commit status** of the head commit and
   then uses the documented branch URL `https://<project>-git-<branch>-<scope>.vercel.app`. This
   departs from the issue's "use the GitHub deployments or deployment_status API", which would time
   out on every run. It also covers a head commit whose status is "Skipped - Not affected": no
   deployment exists for it, but the branch URL serves the same web code. "Canceled by Ignored Build
   Step" is different: the commit's code was not built, so that must fail.
2. **`@example.test` addresses cannot work on hosted Supabase.** Without custom SMTP it mails only
   the project's team, 2 per hour. Its extended email validation also refuses `.test`. "Send code"
   would fail and the code field would never show. `apps/web/app_docs/e2e.md` leaves this to this
   issue. Resend's `delivered+<label>@resend.dev` addresses accept mail, never bounce, and support
   labels, so the suite moves to them on every target and staging sends through Resend SMTP.
3. **Supabase Auth limits mails per user** (60 seconds by default on hosted, 1 second in our
   `config.toml`). `auth.admin.generateLink` counts as a sent mail, and `guest-message.spec.ts` calls
   it for the host shortly before that host presses "Send code". Staging needs the 1 second setting.
4. **The repository is public, so its workflow artifacts are too.** A Playwright trace records request
   headers and cookies. The bypass secret and sessions must never be in one, so traces are off on a
   remote target; screenshots and the HTML report stay.
5. **`extraHTTPHeaders` sends a header to every origin a page calls**, here Supabase and PostHog.
   So the bypass header goes out in one request to the preview only, with
   `x-vercel-set-bypass-cookie: true`, and the browser contexts start with the cookie it returns.

## Relevant Files

Use these files to resolve the chore:

- `README.md`, `AGENTS.md`, `.adw/project.md`: release section, quality table, and the rule that
  names the only workflow allowed to use `--db-url`.
- `docs/conditional-docs.md`: documentation index; its constraints section repeats that rule.
- `.github/workflows/migrations.yml`: the pattern to copy (CLI pin, throwaway signing key, masking,
  `db push`, secrets only in step `env`).
- `.github/workflows/ci.yml`: the `e2e` job to copy (Node, Chromium, artifact upload).
- `scripts/mask-db-url.sh`: masks the parts of the database URL; must accept a second variable name.
- `scripts/vercel-ignore.sh`: why an ADW branch may have no preview (read only).
- `packages/dev-stack/AGENTS.md`, `packages/dev-stack/src/prod-migrations.unit.test.ts`: where and how
  CI scripts are unit tested.
- `turbo.json`: `dev-stack#test` inputs and `web#e2e` pass-through variables.
- `apps/web/AGENTS.md`, `apps/web/app_docs/e2e.md`: rules and documentation of the suite.
- `apps/web/playwright.config.ts`, `apps/web/e2e/support/{target,namespace,accounts}.ts`: target,
  names and users of the suite.
- `apps/web/scripts/e2e-cleanup-core.ts`: `isE2eEmail` and the email domain. `e2e-cleanup.ts` and
  `e2e-cleanup-args.ts` already support staging and do not change.
- `apps/web/tests/e2e-support.unit.test.ts`,
  `apps/web/tests/integration/e2e-cleanup.integration.test.ts`: tests that pin the email format.
- `apps/web/.env.example`, `apps/web/src/lib/{env,stripe}.ts`,
  `apps/guest-communication-agent/.env.example`,
  `apps/guest-communication-agent/src/online-evals/config.ts`,
  `apps/guest-communication-agent/src/outbox/providers.ts`: the variables the apps read.
- `apps/guest-communication-agent/README.md`: its "Vercel previews" paragraph gets a pointer.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`: "Hosted deploy checklist",
  the signing key import steps to link to.
- `supabase/app_docs/production-migrations.md`,
  `supabase/app_docs/backward-compatible-migrations.md`: release stages and the masking script.
- `supabase/config.toml`, `supabase/templates/`: auth settings and email templates to mirror (read only).

### New Files

- `.github/workflows/staging-e2e.yml`: the workflow.
- `scripts/check-staging-secrets.sh`: says which secrets are missing and sets `ready`.
- `scripts/wait-for-vercel-preview.sh`: waits for the preview and outputs its URL.
- `packages/dev-stack/src/staging-e2e.unit.test.ts`: tests of both scripts and of the docs table.
- `apps/web/e2e/support/preview-access.ts`: exchanges the bypass secret for a cookie.
- `docs/staging.md`: the owner's checklist.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom. Never run `supabase db push`, any `--db-url`
command, `gh workflow run`, or the suite or cleanup against a hosted target.

### 1. Let the mask script take a variable name

- `scripts/mask-db-url.sh [VARIABLE]`: the variable to read, default `SUPABASE_DB_URL`. Accept only
  `SUPABASE_DB_URL` and `STAGING_SUPABASE_DB_URL`, anything else is an error. Read it with `${!name}`
  and name that variable in the "secret is empty" error. Update the header comment. `migrations.yml`
  does not change.
- Extend the `mask-db-url.sh` tests in `prod-migrations.unit.test.ts`: with the staging name the same
  parts are masked, an empty value names `STAGING_SUPABASE_DB_URL`, an unknown name fails. The
  existing cases stay as they are.

### 2. Add `scripts/check-staging-secrets.sh`

- The list of required secrets lives here once: `STAGING_SUPABASE_DB_URL`, `STAGING_SUPABASE_URL`,
  `STAGING_SUPABASE_ANON_KEY`, `STAGING_SUPABASE_SERVICE_ROLE_KEY`,
  `VERCEL_AUTOMATION_BYPASS_SECRET`.
- It never receives a secret. For each name it reads `HAS_<NAME>`, which the workflow sets with
  `${{ secrets.<NAME> != '' }}`. A value other than `true` or `false` (a line forgotten in the
  workflow) exits 1, so a typo cannot turn into a silent skip.
- Any missing: print exactly one line,
  `::notice title=Staging e2e skipped::Missing secret: A, B. See docs/staging.md.`, write
  `ready=false` to `$GITHUB_OUTPUT`, exit 0. All set: write `ready=true`, exit 0.

### 3. Add `scripts/wait-for-vercel-preview.sh`

- Environment: `GITHUB_REPOSITORY`, `GH_TOKEN`, `HEAD_SHA`, `HEAD_BRANCH`, `VERCEL_PROJECT`,
  `GITHUB_OUTPUT`, and optional `WAIT_TIMEOUT_SECONDS` (900) and `WAIT_INTERVAL_SECONDS` (15).
- Poll `gh api "repos/$GITHUB_REPOSITORY/commits/$HEAD_SHA/status?per_page=100"`. With `jq --arg`,
  pick the status whose context starts with `Vercel` and ends with a space plus the project name, so
  the dash in the context is never written in a file.
  - none yet, or `pending`: wait. A failing `gh` call is retried until the timeout too.
  - `failure` or `error`: exit 1 with an `::error::` line that holds the `target_url`.
  - `success` with description `Canceled by Ignored Build Step`: exit 1, "no preview was built for
    this commit" (`scripts/vercel-ignore.sh`).
  - any other `success`, "Skipped - Not affected" included: continue.
- Build the URL. Take `<scope>` and `<project>` from the `target_url`, which must match
  `https://vercel.com/<scope>/<project>/<id>`. Slug of the branch: lower case, each run of other
  characters than `a-z0-9` becomes one `-`, none at the ends. If the label before `.vercel.app` is
  longer than 63 characters, exit 1: Vercel shortens it in a way we cannot derive.
- Print the URL and write `url=<url>` to `$GITHUB_OUTPUT`. On timeout exit 1, naming the commit, the
  project and the last state seen.
- Bound the loop with bash `SECONDS`.

### 4. Test the scripts

- Create `packages/dev-stack/src/staging-e2e.unit.test.ts`, with the `spawnSync("bash", ...)` pattern
  of `prod-migrations.unit.test.ts` and a temporary `GITHUB_OUTPUT`.
- `check-staging-secrets.sh`: all missing and one missing (exactly one stdout line, names the right
  secrets, exit 0, `ready=false`); all set (`ready=true`, no notice); an unset `HAS_` variable (exit 1).
- `wait-for-vercel-preview.sh`: put a fake executable `gh` first on `PATH` that prints fixture JSON,
  the next file on each call. Use interval 0, and timeout 0 or 1 for the timeout case. Cases: pending
  then success gives `https://host-issebya-web-git-develop-acme.vercel.app`; `feat/Some_Thing` gives
  `feat-some-thing`; "Skipped - Not affected" gives the URL; ignored build, `failure`, timeout and a
  too long label exit 1; the agent project's status is not mistaken for the web one. The fixture
  context uses `\u2013` for Vercel's dash.
- The workflow file: read `.github/workflows/staging-e2e.yml` as text and assert that every name in
  the script's list appears as `HAS_<NAME>: ${{ secrets.<NAME> != '' }}` three times (three jobs).
- `docs/staging.md`: every variable name in both `.env.example` files and every `ONLINE_EVAL_*` name in
  `online-evals/config.ts` appears in backticks in the doc.
- `turbo.json`, `dev-stack#test` inputs: add both new scripts, `.github/workflows/staging-e2e.yml`,
  `docs/staging.md`, both `.env.example` files and `online-evals/config.ts`.

### 5. Give the suite addresses that hosted Supabase and Resend accept

- `apps/web/scripts/e2e-cleanup-core.ts`: replace `E2E_EMAIL_DOMAIN` with one helper,
  `e2eEmail(name)`, that returns `delivered+<name>@resend.dev`, and make `isE2eEmail(email, prefix)`
  match `delivered+<prefix>...@resend.dev`. A comment says why: Resend accepts and drops these, they
  never bounce, and hosted Supabase refuses `.test`. Export only what is used (knip).
- `apps/web/e2e/support/namespace.ts`: build both emails with `e2eEmail`.
- Update `e2e-support.unit.test.ts` and the emails in `e2e-cleanup.integration.test.ts`. Keep each
  decoy meaningful: one `delivered+not-e2e-...@resend.dev` and one e2e-looking name on another domain.
- Unit test: the longest name of a real run id with a retry keeps the part before `@` within 64
  characters.
- The suite and cleanup keep refusing every address outside this shape.

### 6. Let the suite open a protected preview

- Create `apps/web/e2e/support/preview-access.ts` with a function that takes the base URL and the
  secret and returns a Playwright storage state:
  - `request.newContext()` from `@playwright/test`, one `GET <baseUrl>/` with the headers
    `x-vercel-protection-bypass` and `x-vercel-set-bypass-cookie: true`, and `maxRedirects: 0`; then
    `storageState()`, then dispose. (Checked: the cookie of a redirect that is not followed is kept.)
  - No cookie, and either a status of 400 or more or a redirect to another host: throw "the preview
    refused VERCEL_AUTOMATION_BYPASS_SECRET", without the value or the response body. No cookie but a
    page of the same host means protection is off: continue with an empty state.
- In `apps/web/playwright.config.ts`, for a remote target with the secret set, call it once and keep
  the JSON in `process.env.E2E_PREVIEW_STATE`, the way `loadTarget` shares values, so workers do not
  repeat it. Pass it as `use.storageState`. (Checked: contexts made with `browser.newContext()`
  inherit it, so no spec changes.)
- A local target never sends the header, whatever the environment holds.
- For a remote target also set `trace: "off"` with the reason (public artifacts), a test timeout of
  90 seconds and an `expect` timeout of 15 seconds (network and cold starts). Local values stay.
- `turbo.json`, `web#e2e` `passThroughEnv`: add `VERCEL_AUTOMATION_BYPASS_SECRET`.
- Unit test with a `node:http` server on 127.0.0.1: both headers arrive, the cookie comes back; a 401
  throws a message without the secret; a redirect to another host throws; a plain 200 gives no cookies.

### 7. Create `.github/workflows/staging-e2e.yml`

- Header comment: what it does, that it touches only staging, that it skips without secrets, and a
  pointer to `docs/staging.md`.
- Triggers: `pull_request` with `branches: [main]`, `workflow_dispatch`, and a commented out
  `schedule` with the note "turn on when the product has real users".
- Workflow `permissions: contents: read`. All secrets only in the `env` of the steps that use them,
  never at job level, never echoed.
- Each job starts with checkout, then the step `secrets` that runs `check-staging-secrets.sh` with the
  five `HAS_` values. Every later step has `if: steps.secrets.outputs.ready == 'true'`.
- `staging-migrate`: `timeout-minutes: 15`, concurrency `staging-db`, `cancel-in-progress: false`.
  - On `workflow_dispatch` from another branch than `develop` or `main`, fail before touching the
    database: a feature branch's migration would stay in staging's history and block later runs.
  - Then as in `migrations.yml`: CLI 2.116.0, throwaway signing key,
    `bash scripts/mask-db-url.sh STAGING_SUPABASE_DB_URL`, and
    `supabase db push --db-url "$STAGING_SUPABASE_DB_URL" --yes`. No `--include-all`, no seed.
- `staging-e2e`: `needs: staging-migrate`, `timeout-minutes: 40`, extra permission `statuses: read`.
  - Wait step with `HEAD_SHA: ${{ github.event.pull_request.head.sha || github.sha }}`,
    `HEAD_BRANCH: ${{ github.head_ref || github.ref_name }}`, `VERCEL_PROJECT: host-issebya-web`,
    `GH_TOKEN: ${{ github.token }}`. Values reach the script only through `env`.
  - Corepack, Node 24 with yarn cache, `yarn install --immutable`, Chromium with `--with-deps`.
  - `yarn turbo run e2e --filter=./apps/web` with `E2E_BASE_URL` from the wait step,
    `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `E2E_SUPABASE_SERVICE_ROLE_KEY`
    from the staging secrets, and `VERCEL_AUTOMATION_BYPASS_SECRET`.
  - On failure of a ready run upload `playwright-report/` and `test-results/` as
    `staging-playwright-report`, 7 days, as `ci.yml` does.
- `staging-cleanup`: `needs: staging-e2e`, `if: always()`, `timeout-minutes: 10`. Install, then
  `yarn workspace web e2e:cleanup --older-than-days 7` with `E2E_ALLOW_CLEANUP: staging`,
  `NEXT_PUBLIC_SUPABASE_URL` and `E2E_SUPABASE_SERVICE_ROLE_KEY`.
- Run `actionlint .github/workflows/staging-e2e.yml`.

### 8. Write `docs/staging.md`

Short intro (what staging is, when it runs, what it costs), then a checklist in this order. No secret
value anywhere; write `<scope>` for the Vercel team slug.

1. **Supabase staging.**
   - Connection string: Connect, Session pooler, port 5432, password percent-encoded.
   - JWT keys: import a **separate** ES256 key for staging, same steps as production (link the hosted
     checklist). Never reuse production's key.
   - Authentication, URL Configuration: site URL
     `https://host-issebya-web-git-develop-<scope>.vercel.app`, redirect URL
     `https://*-<scope>.vercel.app/**`.
   - Authentication, SMTP: Resend (`smtp.resend.com`, port 465, user `resend`, an API key, a sender on
     the verified domain). Minimum interval per user: 1 second. Email rate limit: 30 per hour or more.
     Say why (facts 2 and 3); a run sends about 3 login mails, which count in Resend's quota.
   - Email OTP length 6, as the login form expects, and the two templates of `supabase/templates/`.
   - Bookings switch, after the first `staging-migrate`, in the SQL Editor:
     `update public.platform_setting set bookings_enabled = true;`.
   - A free project pauses after about a week of low activity. Before a release open the dashboard and
     press Resume project if needed, then re-run the workflow.
2. **Vercel, both projects.** Settings, Environment Variables, environment **Preview** only. One table
   per app: variable, value on Preview, where it comes from. Redeploy `develop` after a change. Cover
   every name in both `.env.example` files, the seven `ONLINE_EVAL_*`, `INNGEST_SIGNING_KEY`,
   `INNGEST_ENV`, and a line on platform variables nobody sets (`NODE_ENV`, `NEXT_RUNTIME`, `PORT`,
   `VERCEL_*`). Decisions to record:
   - Supabase URL and keys: the staging project's. Web never gets the secret key.
   - `SUPABASE_AGENT_JWT_PRIVATE_JWK`: the staging key. `WEB_APP_URL`: the `develop` branch URL.
   - `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM`: required, or the agent does not boot.
     `SMTP_HOST` and `SMTP_PORT`: unset.
   - `NEXT_PUBLIC_POSTHOG_KEY` on web: a placeholder such as `phc_staging`, never the production key.
     It must not be empty, or `/privacy` has no choice and `privacy-consent.spec.ts` fails. On the
     agent: empty.
   - `OPENROUTER_API_KEY`: empty keeps staging free; the suite needs no AI reply. The embedding job
     then fails in the branch environment only. For manual AI tests use a separate key with a low limit.
   - `ONLINE_EVAL_SAMPLE_PERCENT=0`; the other six unset.
   - Stripe: test mode keys. The webhook secrets stay unset until the Stripe issue (#329).
   - `BOOKINGS_ENABLED=true` in both apps, together with the database switch.
   - `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY`: set by the Inngest integration for Preview, the
     branch keys, never production's. `INNGEST_DEV`, `INNGEST_ENV`: unset.
3. **Vercel protection bypass.** Web project: Settings, Deployment Protection, Protection Bypass for
   Automation, add a secret; the same value is the GitHub secret. The agent project gets its own.
4. **Inngest.** Vercel integration enabled for both projects; the agent's bypass secret in
   "Deployment protection key", then redeploy. Check: environment switcher, `develop`, Apps shows
   `host-issebya-agent` synced with its functions. Branch environments share the account's usage with
   production, are archived 3 days after the last deploy, and our crons run in them: look at the usage
   page and archive `develop` by hand after a release when it matters. The suite does not need them.
5. **Stripe.** Test mode only; the preview's webhook endpoint is #329.
6. **GitHub, last.** Settings, Secrets and variables, Actions: table of the five secrets and where each
   value comes from. Setting them turns the workflow on. Add the checks to the `protect-main` ruleset
   only after a green run; while secrets are missing the jobs pass without testing anything.

Then "When it fails": paused project; "Remote migration versions not found" (a pull request into `main`
lacks a migration that staging already has: bring that branch up to date with `develop`); an edited
migration that staging already applied; no preview or a timeout; bypass refused; "Send code" shows an
error (SMTP, interval or rate limit). Say that a push during a run moves the branch URL to the newer
build, so re-run then.

### 9. Update the release documentation and the rules

- `README.md`: Releasing gets the order (pull request into `develop`: `check`, `db`, `e2e` on the local
  stack; release pull request into `main` adds `staging-migrate`, `staging-e2e`, `staging-cleanup`; the
  merge runs `migrate` and the deploy) and says a skipped run is green but proves nothing. Update the
  end-to-end row of the quality table and the gates paragraph, and link `docs/staging.md` from the
  one-time setup.
- `supabase/app_docs/backward-compatible-migrations.md`: one or two sentences: staging applies the same
  migrations on kept data before production does.
- `supabase/app_docs/production-migrations.md`: the mask script's argument, and `staging-e2e.yml` in the
  list of places that pin the CLI version.
- `apps/web/app_docs/e2e.md`: this spec, the address format, the "Users" paragraph on real mail, a
  "Staging" section (bypass cookie, no trace, timeouts), the new variable, and the new tests.
- `apps/guest-communication-agent/README.md`: "Vercel previews" links to `docs/staging.md`.
- `AGENTS.md`, `.adw/project.md` (Protected) and `docs/conditional-docs.md` (constraints) say
  `migrations.yml` is the only exception to the `--db-url` rule. Name `staging-e2e.yml` as the second:
  GitHub runs it, it uses only `STAGING_SUPABASE_DB_URL`, and nobody runs its commands by hand. The
  production secret stays in `migrations.yml` alone. Keep the profile's nine headings.
- `docs/conditional-docs.md`: an entry for `docs/staging.md` under "Cross-cutting constraints": when
  changing `staging-e2e.yml` or its scripts, when a `staging-*` job fails, when adding an environment
  variable to either app. Extend the entries of `production-migrations.md` and `e2e.md` if needed.

### 10. Check what a failing remote run leaves in its report

- Create a throwaway run against a host that cannot resolve, with made-up values:
  `E2E_BASE_URL=https://e2e.invalid`, `NEXT_PUBLIC_SUPABASE_URL=https://supabase.invalid`, made-up keys,
  and `E2E_PREVIEW_STATE` preset to an empty state so the exchange is skipped. Run
  `yarn workspace web e2e`; it must fail quickly.
- Confirm that neither made-up key is in `apps/web/playwright-report/` or `apps/web/test-results/`
  (the report embeds a base64 zip: unpack it before searching) and that there is no `trace.zip`. Then
  delete the two gitignored folders.

### 11. Run the validation commands

- Run every command below. Record the output of the "missing secret" run for the pull request.

## Test Coverage

- Unit (Vitest, `packages/dev-stack`): `check-staging-secrets.sh` prints one line and exits 0 when a
  secret is missing. This is the acceptance's proof of the skip; a wrong skip would block or fake a release.
- Unit (same file): `wait-for-vercel-preview.sh` maps each Vercel status to wait, URL or failure.
  Nothing else can catch this before a real release pull request.
- Unit (same file): the workflow passes every required secret flag in all three jobs, and
  `docs/staging.md` names every variable of both apps, so a new variable cannot be forgotten.
- Unit (`prod-migrations.unit.test.ts`): the mask script works for the staging variable and still for
  production.
- Unit (Vitest, `apps/web`): the bypass exchange, and that an error never holds the secret.
- Unit and integration (existing files, updated): the address format, and that the cleanup deletes only it.
- E2E (existing three flows, run locally): they pass with the new addresses. No new spec: no
  user-visible flow changes.
- Not testable here: the hosted run itself. The owner proves it with the first green run.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

These do not depend on each other and may run at the same time:

- `actionlint .github/workflows/staging-e2e.yml`: workflow syntax, expressions and embedded shell.
- `yarn prettier --check .`: format.
- `yarn check:em-dash`: house rule (tracked files only, so `git add` the new files first).
- `yarn knip`: dead code, such as a leftover export.
- `yarn turbo run typecheck`: types in every workspace.
- `yarn turbo run lint`: lint in every workspace.
- `env HAS_STAGING_SUPABASE_DB_URL=false HAS_STAGING_SUPABASE_URL=true HAS_STAGING_SUPABASE_ANON_KEY=true HAS_STAGING_SUPABASE_SERVICE_ROLE_KEY=true HAS_VERCEL_AUTOMATION_BYPASS_SECRET=true GITHUB_OUTPUT=/dev/null bash scripts/check-staging-secrets.sh`:
  prints the skip line and exits 0.

Then in order, because they share the local database or `apps/web/.next`:

- `yarn supabase start`: the integration tests and the suite need the local stack. No reset: `supabase/`
  has only documentation changes.
- `yarn turbo run test`: every unit and integration test.
- `yarn turbo run build`: both apps build.
- `set -a; . ./.ports.env; set +a; E2E_BASE_URL="http://localhost:$PORT" yarn workspace web e2e`: the
  three flows pass with the new addresses on the local stack.

## Notes

- **Departure from the issue:** commit status plus branch URL instead of the deployments API, because
  that API is empty here (fact 1). Vercel has a "`deployment_status` Events" toggle in its Git settings,
  but relying on it would still fail for a commit Vercel skips as not affected.
- **For the owner, cost:** the agent has three crons that run every minute and several others. Inngest
  counts branch environments in the same usage as production, so an active `develop` environment adds
  to it. That is why the checklist asks to look at the usage page and to archive after a release.
- **Production addresses:** nothing in `src/` changes. Old local `e2e-...@example.test` users are no
  longer matched by the cleanup; `yarn supabase db reset` removes them.
- The pull request of this issue targets `develop`, so the workflow does not start on it. Once merged,
  it starts on the open release pull request and skips until the secrets exist.
- Pull requests from forks never receive secrets, so they skip too.
- `workflow_dispatch` works once the file is on the default branch, `develop`.
- No new dependency. Suggested commit scope: none (root, several workspaces).
