# End-to-end tests (Playwright)

**Specifications:**

- specs/issue-327-adw-86ff12ce-sdlc_planner-playwright-e2e-suite.md
- specs/issue-328-adw-a1d6561e-sdlc_planner-staging-e2e-release-pr.md
- specs/issue-329-adw-3ea07e26-sdlc_planner-e2e-stripe-test-mode-flows.md

## Overview

`apps/web/e2e/*.spec.ts` drives the built app in Chromium against a real Supabase. It catches what
no other layer does: a broken link between pages, server actions, session cookies, RLS and Realtime
working together. It uses no paid service (Stripe only in its free test mode), and no secret on the local stack. Before a release the
same suite runs on the hosted staging, see [Staging](#staging).

| Spec                      | Flow                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `host-content.spec.ts`    | A new host logs in, creates the tenant, a property, a unit and a knowledge base entry, then deletes the entry             |
| `guest-message.spec.ts`   | A guest writes to a host on the Free plan, the host answers from the inbox, the guest sees the answer without reload      |
| `privacy-consent.spec.ts` | A logged-out visitor accepts analytics on `/privacy` and the choice survives a reload                                     |
| `stripe-payouts.spec.ts`  | Staging only. A new host starts the payout setup and lands on Stripe's onboarding page                                    |
| `stripe-booking.spec.ts`  | Staging only. A guest pays on Stripe Checkout with the test card, the real webhook confirms the booking, the host sees it |

## How it works

All paths are under `apps/web/`.

- `playwright.config.ts`: resolves the target, sets the run id, and builds and starts the app when it
  is local
- `e2e/support/target.ts`: the base URL and the Supabase URL and keys
- `e2e/support/web-server-env.ts`: the environment of that web server
- `e2e/support/preview-access.ts`: the cookie that opens a protected Vercel preview
- `e2e/support/namespace.ts`: run id and names
- `e2e/support/accounts.ts`: test users, login, a host with a unit, a tenant ready for bookings, the
  declined consent cookie
- `e2e/support/stripe.ts`: the skip of the `@stripe` flows, the mark on a connected account, the Checkout form
- `scripts/e2e-stripe-key.ts`: the Stripe key guard, shared by the suite and the cleanup
- `scripts/e2e-cleanup.ts`, `e2e-cleanup-args.ts`, `e2e-cleanup-core.ts`, `e2e-cleanup-stripe.ts`: the
  cleanup command, its target guard, and what it selects and deletes in the database and at Stripe

## Run it locally

```sh
yarn workspace web playwright install chromium   # once per Playwright version
yarn supabase start
yarn workspace web e2e
```

The suite builds the app and starts it itself (`next build`, `next start`), never a dev server, on
the port of `E2E_BASE_URL` (default `http://localhost:3000`). It never uses a server that already
runs there: that may be another app, so a busy port is an error. Choose another port with
`E2E_BASE_URL=http://localhost:3100 yarn workspace web e2e`. The build writes `apps/web/.next`, so
do not run it next to another build of the app.

A test may take 90 seconds and an `expect` 15, on every target: a busy machine is as slow as a remote app.

A failed test keeps a trace and a screenshot in `apps/web/test-results/`. Open the report with
`yarn workspace web playwright show-report`.

## Environment variables

| Variable                          | Meaning                                                                                      |
| --------------------------------- | -------------------------------------------------------------------------------------------- |
| `E2E_BASE_URL`                    | The app under test. On this machine it is built and started; a remote one not                |
| `NEXT_PUBLIC_SUPABASE_URL`        | The Supabase of that app                                                                     |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`   | Its anon key                                                                                 |
| `E2E_SUPABASE_SERVICE_ROLE_KEY`   | Its service role key, for users and the cleanup only                                         |
| `E2E_RUN_ID`                      | Lowercase letters and digits. Made up when unset                                             |
| `E2E_ALLOW_CLEANUP`               | `staging` lets the cleanup run on a non-local Supabase                                       |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Opens a protected Vercel preview. Ignored for a local app                                    |
| `STRIPE_SECRET_KEY`               | A Stripe test key for the `@stripe` flows and the cleanup, see [Stripe flows](#stripe-flows) |

For a local app, missing Supabase values come from `yarn supabase status -o env`
(`e2e/support/target.ts`). For a remote app all three must be set. A local app with a hosted
Supabase, or the reverse, is refused.

## Users

The app has only the email code login. `createUser` makes a confirmed user with the admin API;
`login` types the email in the real form, presses "Send code", then reads a code with
`auth.admin.generateLink` and types it. That code replaces the emailed one, so no mailbox is read.
The service role key does one more thing in a run: `allowBookings` marks an `e2e-` tenant as ready for
bookings, with a made-up account id, because a host gets there only by finishing Stripe's own form. The property and unit of the guest flow are created
with the host's own session under RLS.

On a remote target "Send code" sends a real email. Every address is therefore
`delivered+<name>@resend.dev` (`e2eEmail` in `scripts/e2e-cleanup-core.ts`), Resend's test inbox: it
accepts and drops the mail, so nothing bounces. Hosted Supabase refuses `.test` addresses. On the local
stack the mail goes to Mailpit, as always.

## Namespace and cleanup

- Every user, tenant, property and unit is named `e2e-<runId>-<scope>...` by `namesFor`
  (`e2e/support/namespace.ts`), and emails are `delivered+<name>@resend.dev`. The seeded demo data is never
  used, no reset is needed, and runs do not collide. A CI retry gets names of its own.
- A run leaves its data. `yarn workspace web e2e:cleanup --older-than-days 7` deletes tenants, then
  users, that carry the prefix and are older than that. `0` means all of it, also a run in progress.
- The cleanup refuses a non-local Supabase unless `E2E_ALLOW_CLEANUP=staging`. It skips a user who is
  still a member of a tenant, so no tenant loses its owner. It prints counts, never an email or a key.

- With a Stripe test key the cleanup also deletes connected accounts older than the same limit, see
  [Stripe flows](#stripe-flows).

## Stripe flows

The flows tagged `@stripe` use the real Stripe API in test mode. They need a test key **and** a remote
target. The local app runs without Stripe, and Stripe cannot reach its webhook. `STRIPE_SECRET_KEY` decides
(`decideStripeFlows`):

| Key                      | What happens                                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------------- |
| `sk_live_` or `rk_live_` | The whole run stops before any test, on a local target too. The cleanup stops before any delete |
| Missing, or another kind | The flows skip, with the reason in the output and the report                                    |
| `sk_test_`               | The flows run on a remote target, and skip on a local one                                       |

- The app writes only `tenant_id` in a connected account's metadata. The payouts flow finds the account by
  it, which proves that Stripe has the account, and adds `e2e: <tenant name>`.
- The cleanup deletes accounts with that mark, or with an e2e email when the test died before marking.
  Test payments cannot be deleted at Stripe; they cost nothing.
- The booking must be confirmed by Stripe's webhook through Inngest. No test may confirm it another way.
- Checkout has protection against automated use. If it shows a captcha, the app may be fine. Never work around it.

To run only these flows against staging, set the variables above for it and add `--grep @stripe` to
`yarn workspace web e2e`. The webhook setup is in [`docs/staging.md`](../../../docs/staging.md#5-stripe).

## Staging

`.github/workflows/staging-e2e.yml` runs the suite on the Vercel preview of a release pull request, with
the staging Supabase. The setup and the failure list are in
[`docs/staging.md`](../../../docs/staging.md). On a remote target:

- Nothing is built or started, and all Supabase values come from the environment.
- `preview-access.ts` sends `VERCEL_AUTOMATION_BYPASS_SECRET` in one request to the preview and gives every
  browser context the cookie it gets back, contexts of `browser.newContext()` included. Never set the secret
  in `extraHTTPHeaders`: that header goes to every origin a page calls, Supabase and PostHog too.
- There is no trace. It would record cookies and request headers, and the workflow artifacts of a public
  repository are public. Screenshots and the HTML report stay.

## What the web server cannot reach

`next build` and `next start` load `.env.production`, but a variable that is already set wins, even
an empty one. So `e2e/support/web-server-env.ts` sets every variable of `.env.example`: a unit test
fails when a new one is missing there.

- Inngest points at a closed port, so no event reaches an agent on this machine, which would pay for
  a model call. The log line `could not send the kb/changed event` is expected.
- PostHog has a fake key (`/privacy` shows the choice only with one) and a closed port.
- Stripe is empty and bookings are off.
- The service role key is empty: the app never sees it.

## CI

The `e2e` job of `.github/workflows/ci.yml` starts the runner's own local stack and runs
`yarn turbo run e2e --filter=./apps/web` with one retry. When it fails, the report, traces and
screenshots are the `playwright-report` artifact, kept for 7 days. It is not a required check yet.
The turbo task is separate from `test`, so the pre-push hook does not run it.

## Testing

The suite's own helpers have tests in `yarn turbo run test --filter=./apps/web`:

- `tests/e2e-support.unit.test.ts`: target resolution, names, and the web server env against
  `.env.example`
- `tests/e2e-preview-access.unit.test.ts`: the bypass request, its cookie, and that no error shows the
  secret
- `scripts/e2e-cleanup.unit.test.ts`: the cleanup's arguments and target guard
- `scripts/e2e-stripe-key.unit.test.ts`: the Stripe key guard
- `scripts/e2e-cleanup-stripe.unit.test.ts`: which connected accounts the cleanup deletes and keeps, with a
  fake Stripe
- `tests/integration/e2e-cleanup.integration.test.ts`: what the cleanup deletes and keeps, on the
  local stack

## Adding a flow

1. Take names from `testNames("<short scope>", testInfo.retry)`; never a literal, never seeded data.
2. Call `declineAnalytics(context)`, or the consent banner may cover a button.
3. Find elements by role, label or text only. No CSS class and no `waitForTimeout`.
4. After a link to another page, wait for that page's heading before filling a field: the old page may
   have a field with the same label.
5. A first click after a full page load can come before hydration and do nothing. Wrap the click and
   its visible result in `expect(...).toPass()`.
6. The local stack allows 30 code checks per 5 minutes, and a run uses four. A much larger suite
   should reuse sessions (`storageState`).
7. Tag a flow that needs Stripe `@stripe` and call `test.beforeEach(skipWithoutStripe)`.
