# Staging: setup checklist for the owner

Staging is a hosted copy of production for the last test before a release: its own Supabase project,
the Vercel preview of the release branch (`develop`), and an Inngest branch environment. It never
touches production data.

[`staging-e2e.yml`](../.github/workflows/staging-e2e.yml) uses it on every pull request into `main`,
and on demand (Actions, Staging e2e, Run workflow). Run it from `develop`. The workflow also accepts
`main`, but `main` is the production branch, so its branch URL serves the production build with the
Production settings, not staging.

| Job               | What it does                                                                                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `staging-migrate` | Applies the pending migrations to the staging database. Its data is kept, as in production                                                                                             |
| `staging-e2e`     | Checks that the service role can read the database, waits for the Vercel preview of the head commit, then runs the [Playwright suite](../apps/web/app_docs/e2e.md) of `apps/web` on it |
| `staging-cleanup` | Deletes test data older than 7 days, also after a failed run                                                                                                                           |

It is free as long as every service stays in its free plan. A nightly run is prepared in the
workflow but commented out until the product has real users.

**Until all five GitHub secrets are set (step 6), each job prints one notice that names the missing
ones and passes. A green run with that notice has tested nothing.**

Do the steps in this order. Never write a secret value into a file, an issue or a commit. `<scope>`
is the slug of the Vercel team, the first part of every address under `vercel.com/`.

## 1. Supabase, the staging project

- [ ] **New project:** when you create it, keep the Data API option that exposes new tables automatically
      turned on. It grants `anon`, `authenticated` and `service_role` access to everything new in `public`,
      and the migrations rely on that. Supabase turns it off by default for new projects since 2026-05-30
      ([changelog](https://supabase.com/changelog/45329)), and its label in the dashboard may change. A
      project created without it needs "Default grants" below.
- [ ] **Connection string.** Connect (top bar), Session pooler, port 5432. Replace the password
      placeholder with the database password, percent-encoded (`@` becomes `%40`). Keep it for step 6.
- [ ] **Agent signing key.** Project Settings, JWT Keys: import an ES256 key made for staging only.
      The steps are the same as for production, see the
      [hosted deploy checklist](../apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md#hosted-deploy-checklist-owner-only-not-adw).
      Never reuse the production key: whoever holds it can sign tokens for production.
- [ ] **URLs.** Authentication, URL Configuration:
  - Site URL: `https://host-issebya-web-git-develop-<scope>.vercel.app`
  - Redirect URLs: `https://*-<scope>.vercel.app/**`
- [ ] **SMTP.** Authentication, Emails, SMTP Settings, enable custom SMTP: host `smtp.resend.com`,
      port `465`, user `resend`, password a Resend API key, sender an address on the domain verified in
      Resend. Without it Supabase mails only the members of the project's team, 2 per hour, and "Send
      code" fails.
- [ ] **Minimum interval per user:** 1 second, on the same SMTP page. The suite asks for two codes for
      the same user within seconds, and the default is 60 seconds.
- [ ] **Email rate limit.** Authentication, Rate Limits: 30 emails per hour or more. One run sends about
      6 login emails, plus the booking emails, to Resend's test inbox `delivered+...@resend.dev`. They count in Resend's quota.
- [ ] **Login code.** Authentication, Sign In / Providers, Email: OTP length 6, the only length the login
      form accepts.
- [ ] **Email templates.** Authentication, Emails, Templates: subject `Your sign-in code` and the body of
      [`magic_link.html`](../supabase/templates/magic_link.html) for "Magic Link", and of
      [`confirmation.html`](../supabase/templates/confirmation.html) for "Confirm signup". Without them the
      email holds a link instead of a code.
- [ ] **Bookings switch.** After the first green `staging-migrate`, in the SQL Editor run
      `update public.platform_setting set bookings_enabled = true;`.

**Before each release:** a free project pauses after about a week of low activity. Open its dashboard,
press Resume project if it is paused, wait until it is up, then re-run the workflow.

### Default grants

Only when the project was created without the option of "New project" above, or a backup was restored into
such a project. Run this in the SQL Editor of the staging project:

```sql
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant execute on functions to anon, authenticated, service_role;
```

It changes only objects created later. On an empty project, run it before the first `staging-migrate` and
nothing else is needed.

Objects that already exist need their grants copied from the local schema:

1. Check out the commit whose migrations staging has.
2. Run `yarn supabase start`, then `yarn supabase migration up --local`.
3. Run `bash scripts/print-local-grants.sh`. It reads the access lists (ACLs) of the schemas `public` and
   `private` in the local database, for `anon`, `authenticated`, `service_role` and `PUBLIC`, and prints
   them as `grant` statements.
4. Run the output in the SQL Editor of the staging project. It is one transaction: "does not exist" means
   the local schema and staging differ, and nothing changed.

Never use `grant all on all tables` instead. Migrations revoke some rights on purpose, and that would give
them back.

Then re-run the workflow: the check must pass.

## 2. Vercel, environment variables of both projects

In each project: Settings, Environment Variables, environment **Preview** only, all preview branches.
Leave Production alone. A variable that is one entry for both environments must be split in two first. After a
change redeploy `develop`: a running preview keeps its old values, and `NEXT_PUBLIC_` values are fixed at
build time.

### Web (`host-issebya-web`)

| Variable                        | Value on Preview                                                    | Where it comes from                                                |
| ------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `NEXT_PUBLIC_SUPABASE_URL`      | The staging project's URL                                           | Supabase staging, Project Settings, Data API                       |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | The staging project's publishable key                               | Supabase staging, Project Settings, API Keys                       |
| `WEB_APP_URL`                   | `https://host-issebya-web-git-develop-<scope>.vercel.app`           | The branch URL of `develop`                                        |
| `BOOKINGS_ENABLED`              | `true`                                                              | Fixed. Works only together with the database switch of step 1      |
| `INNGEST_EVENT_KEY`             | The key for branch environments, never production's                 | Set by the Inngest integration (step 4)                            |
| `INNGEST_DEV`                   | Unset                                                               | Local development only                                             |
| `STRIPE_SECRET_KEY`             | A test mode key (`sk_test_`)                                        | Stripe, test mode, Developers, API keys                            |
| `STRIPE_PRICE_PRO`              | The test mode price id of the Pro plan                              | Stripe, test mode, Product catalog                                 |
| `STRIPE_WEBHOOK_SECRET`         | The `whsec_` signing secret of the "Your account" destination       | Step 5                                                             |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | The `whsec_` signing secret of the "Connected accounts" destination | Step 5                                                             |
| `NEXT_PUBLIC_POSTHOG_KEY`       | A placeholder such as `phc_staging`, never the production key       | Made up. Empty would hide the choice on `/privacy` and fail a test |
| `NEXT_PUBLIC_POSTHOG_HOST`      | `https://eu.i.posthog.com`                                          | Fixed                                                              |

The web project never gets the Supabase secret (service role) key.

### Agent (`host-issebya-agent`)

| Variable                             | Value on Preview                                                  | Where it comes from                                |
| ------------------------------------ | ----------------------------------------------------------------- | -------------------------------------------------- |
| `SUPABASE_URL`                       | The staging project's URL                                         | Supabase staging, Project Settings, Data API       |
| `SUPABASE_ANON_KEY`                  | The staging project's publishable key                             | Supabase staging, Project Settings, API Keys       |
| `SUPABASE_SERVICE_ROLE_KEY`          | The staging project's secret key                                  | Supabase staging, Project Settings, API Keys       |
| `SUPABASE_AGENT_JWT_PRIVATE_JWK`     | The private key imported in step 1, one JWK object with its `kid` | Generated for staging, never the production key    |
| `OPENROUTER_API_KEY`                 | Empty                                                             | See the note below                                 |
| `EMAIL_PROVIDER`                     | `resend`                                                          | Fixed. The agent does not start without it         |
| `RESEND_API_KEY`                     | A Resend API key                                                  | Resend, API Keys. Required to start                |
| `EMAIL_FROM`                         | A sender on the verified domain                                   | Resend, Domains. Required to start                 |
| `SMTP_HOST`                          | Unset                                                             | Local development only                             |
| `SMTP_PORT`                          | Unset                                                             | Local development only                             |
| `WEB_APP_URL`                        | The same value as on web                                          | The branch URL of `develop`. Required to start     |
| `BOOKINGS_ENABLED`                   | `true`                                                            | Fixed, the same as on web                          |
| `STRIPE_SECRET_KEY`                  | The same test mode key as on web                                  | Stripe, test mode, Developers, API keys            |
| `NEXT_PUBLIC_POSTHOG_KEY`            | Empty                                                             | Off: staging sends no analytics and no LLM traces  |
| `NEXT_PUBLIC_POSTHOG_HOST`           | `https://eu.i.posthog.com`                                        | Fixed, not used without a key                      |
| `POSTHOG_API_KEY`                    | The same value as production                                      | See the note below                                 |
| `POSTHOG_PROJECT_ID`                 | The host-issebya project id, a number                             | PostHog, Project settings. Not a secret            |
| `POSTHOG_APP_HOST`                   | Unset                                                             | The fixed default `https://eu.posthog.com`         |
| `POSTHOG_EVAL_DATASET_GOLDEN_ID`     | Unset                                                             | Not used by the deployed app, only by the eval CLI |
| `POSTHOG_EVAL_DATASET_SAFETY_ID`     | Unset                                                             | Not used by the deployed app, only by the eval CLI |
| `POSTHOG_EVAL_DATASET_CAPABILITY_ID` | Unset                                                             | Not used by the deployed app, only by the eval CLI |
| `INNGEST_EVENT_KEY`                  | The key for branch environments, never production's               | Set by the Inngest integration (step 4)            |
| `INNGEST_SIGNING_KEY`                | The key for branch environments, never production's               | Set by the Inngest integration (step 4)            |
| `INNGEST_ENV`                        | Unset                                                             | The Inngest SDK takes the branch name from Vercel  |
| `INNGEST_DEV`                        | Unset                                                             | Local development only                             |

**`OPENROUTER_API_KEY`:** empty keeps staging free, and the suite needs no AI reply. The knowledge base
embedding job then fails, in the branch environment only. To try the AI by hand on staging, use a
separate OpenRouter key with a low credit limit.

**`POSTHOG_API_KEY`:** the same project secret key as production, read only, with exactly two scopes:
`llm_prompt:read` and `dataset:read`. Staging needs it because the agent reads its prompts from PostHog,
at the production label, so staging runs the production prompts. Never expose it to the browser.

**No reply traces on staging:** `NEXT_PUBLIC_POSTHOG_KEY` is empty on Preview, so the staging agent sends
no LLM traces of its guest replies, and the online evals in PostHog never see a staging reply.

Nobody sets `NODE_ENV`, `NEXT_RUNTIME`, `PORT` or the `VERCEL_*` variables: the platform does. Keep
"Automatically expose System Environment Variables" on, because the Inngest SDK reads the branch name
from them, and the agent reads `VERCEL_ENV`: without it the schedules would run on staging. A preview runs with `NODE_ENV=production`, so the agent's start checks apply.

## 3. Vercel, protection bypass

- [ ] Web project: Settings, Deployment Protection, Protection Bypass for Automation, add a secret. The
      same value is the GitHub secret `VERCEL_AUTOMATION_BYPASS_SECRET` in step 6.
- [ ] Agent project: the same page, a secret of its own. Inngest needs it in step 4.

The suite sends the web secret in one request to the preview, which answers with a cookie. No other host
ever gets it.

## 4. Inngest, the branch environment

- [ ] Vercel integration (Inngest dashboard, Settings, Integrations, Vercel): enabled for both projects.
      It sets the two keys of step 2 on Preview.
- [ ] In the integration's settings of the agent project, "Deployment protection key": the agent's bypass
      secret of step 3. Without it Inngest cannot reach the preview. Then redeploy `develop`.
- [ ] Check: in the environment switcher choose the branch environment `develop`, open Apps.
      `host-issebya-agent` must be there, synced, with its functions listed.

Branch environments use the same monthly allowance as production. The agent's schedules do not run on
staging, so only real test traffic uses executions. To start a scheduled job by hand: Inngest dashboard,
environment `develop`, Events, Send event, for example `{ "name": "cron/outbox-worker.run", "data": {} }`.
**No outbox email (a booking confirmation, a host notification) leaves staging until
`cron/outbox-worker.run` is sent.** Login codes come from Supabase and are not affected. The nine names:

- `cron/outbox-worker.run`
- `cron/booking-hold-sweeper.run`
- `cron/guest-reply-sweeper.run`
- `cron/ical-scheduler.run`
- `cron/waiting-questions-reminder.run`
- `cron/reservation-sweeper.run`
- `cron/kb-embedding-sweeper.run`
- `cron/booking-transfers.run`
- `cron/kb-review-email.run`

Inngest archives an environment 3 days after its last deploy. Look at the
usage page now and then, and archive `develop` by hand after a release when the usage matters. The next
deploy brings it back. The booking flow of
the suite needs them: the web app hands Stripe's webhook to the agent through Inngest. So `develop` must
be active and the agent synced when the suite runs.

## 5. Stripe

Test mode only, which is free: both apps and the suite refuse a live key. Two flows of the suite use it:
a host starts the payout setup, and a guest pays for a booking that Stripe's webhook confirms.

- [ ] **Connect** is enabled for the test account, as in step 0b of [`manual-test.md`](manual-test.md).
- [ ] **A second bypass secret** in the web project (the page of step 3), used only by Stripe. The preview is
      protected and Stripe cannot send headers, so this secret goes into the endpoint URL. As a separate
      secret it can be replaced without touching GitHub.
- [ ] **Two event destinations.** Stripe, test mode, Workbench, Webhooks, Create an event destination, type
      webhook endpoint. `<secret>` is the second bypass secret:

| Events from        | URL                                                                                                                      | Events                                                                                                                                                      | Its signing secret goes to      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Your account       | `https://host-issebya-web-git-develop-<scope>.vercel.app/api/stripe/webhook?x-vercel-protection-bypass=<secret>`         | `checkout.session.completed`, `checkout.session.expired`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted` | `STRIPE_WEBHOOK_SECRET`         |
| Connected accounts | `https://host-issebya-web-git-develop-<scope>.vercel.app/api/stripe/connect-webhook?x-vercel-protection-bypass=<secret>` | `account.updated`                                                                                                                                           | `STRIPE_CONNECT_WEBHOOK_SECRET` |

- [ ] **The signing secrets.** Put both `whsec_` values into the web project, environment Preview only
      (step 2), then redeploy `develop`.

Every deploy also gets a URL of its own, which changes each time. Always use the **branch URL of
`develop`**, as in the table: it stays the same and shows the newest build. Do not add
`x-vercel-set-bypass-cookie` to it: the preview then answers with a redirect, and Stripe counts a redirect
as a failed delivery.

## 6. GitHub secrets, last

Settings, Secrets and variables, Actions, New repository secret. The workflow starts to do real work once
all five are set.

| Secret                              | Value                                                                                   |
| ----------------------------------- | --------------------------------------------------------------------------------------- |
| `STAGING_SUPABASE_DB_URL`           | The session pooler URL of step 1, with the percent-encoded password. Never production's |
| `STAGING_SUPABASE_URL`              | The staging project's URL, the same value as `NEXT_PUBLIC_SUPABASE_URL` in step 2       |
| `STAGING_SUPABASE_ANON_KEY`         | The staging project's publishable key                                                   |
| `STAGING_SUPABASE_SERVICE_ROLE_KEY` | The staging project's secret key: creates the test users, reads login codes, cleans up  |
| `VERCEL_AUTOMATION_BYPASS_SECRET`   | The web project's bypass secret of step 3                                               |

**Optional, a sixth secret:** `STAGING_STRIPE_SECRET_KEY`, the same test mode key (`sk_test_`) as
`STRIPE_SECRET_KEY` in step 2, because the suite and the cleanup must see the Stripe account the preview
uses. Without it the two Stripe flows skip with a "Stripe flows skipped" notice and everything else runs. A
live key stops the run. Set it only after step 5 is done, or the booking flow fails.

Then run the workflow by hand from `develop`. After a green run without the "Staging e2e skipped" notice,
add `staging-migrate` and `staging-e2e` to the required checks of the `protect-main` ruleset. Not before:
while a secret is missing the jobs pass without testing anything.

## When it fails

- **`staging-migrate` cannot connect:** the project is paused (step 1, "Before each release"), or the
  password in the URL is wrong or not percent-encoded.
- **"Remote migration versions not found in local migrations directory":** staging has a migration that
  this pull request lacks. This happens with a pull request into `main` that does not come from `develop`,
  such as a hotfix. Bring that branch up to date with `develop`.
- **A migration that staging already applied was edited:** staging does not apply it again and keeps the
  old shape. Add a new migration instead (root `AGENTS.md`).
- **"Staging grants missing":** see "Default grants" in step 1. If the grants are right,
  `STAGING_SUPABASE_SERVICE_ROLE_KEY` may hold the publishable key: that role may read `tenant` but not call
  `outbox_due`. The line above the error names the call.
- **"Staging grants check: ...":** the Data API gave another error, or no answer. Look at the URL, the key
  and whether the project is paused.
- **"No Vercel preview ... after 900 seconds":** look at the web project's deployments in Vercel. The build
  is queued, or the branch is not connected.
- **"No preview was built for this commit":** `scripts/vercel-ignore.sh` skips the commits of `-adw-`
  branches. Release from `develop`.
- **"The preview refused VERCEL_AUTOMATION_BYPASS_SECRET":** the GitHub secret and the web project's
  secret differ. Copy it again (step 3). A status of 500 means the preview itself is broken: open its logs.
- **"Send code" shows an error instead of the code field:** the SMTP settings, the minimum interval or the
  email rate limit of step 1.
- **"refusing a live Stripe key":** replace `STAGING_STRIPE_SECRET_KEY` with a test mode key.
- **"the app could not start the onboarding"** (Payouts shows "Could not finish, try again"): the web
  project's log has `[connect] could not start the onboarding` with Stripe's error code.
- **The booking page says "Online booking is not open yet":** the bookings switch of step 1. A "not found"
  page instead means `BOOKINGS_ENABLED` of step 2 is not `true` on web.
- **The trip page stays on "Waiting for payment confirmation":** open the event's deliveries in Stripe. 401 is
  the bypass secret in the URL, 400 the signing secret, 500 a missing signing secret or Inngest. If it was
  delivered, look at the `stripe-booking-event` run in Inngest, environment `develop`.
- **Stripe's payment page shows a captcha or a changed form:** the app may be fine. Stripe protects this page
  against automated use, and the suite does not work around that. Test the payment by hand
  ([`manual-test.md`](manual-test.md)).
- **The booking flow fails in a run for a branch other than `develop`:** `WEB_APP_URL` and the endpoints of
  step 5 point at `develop`, so the guest returns there without a session.
- **Anything else:** the report and screenshots are the artifact `staging-playwright-report` of the run,
  kept for 7 days. It has no trace on purpose: artifacts of a public repository are public, and a trace
  records cookies and request headers.

The suite tests the branch URL, which always shows the newest build. After a push during a run, the tests
may have seen the newer build: re-run the workflow for the last commit.
