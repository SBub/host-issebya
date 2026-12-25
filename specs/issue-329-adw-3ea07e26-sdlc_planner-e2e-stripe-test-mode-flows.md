# Chore: End-to-end Stripe test-mode flows: payout onboarding and booking

## Metadata

issue_number: `329`
adw_id: `3ea07e26`
issue_json: `{"number":329,"title":"End-to-end Stripe test-mode flows: payout onboarding and booking","body":"Blocked by #327 and #328\n\n## Why\n\nThe payout bug (#295) reached production because our tests mock Stripe: Stripe stopped accepting `type: \"express\"`, in test mode too, and no test called the real Stripe API. The owner decided (2026-12-25) that staging uses Stripe **test mode**, which is free (no real money moves). This issue adds the Stripe flows to the end-to-end suite, run only where Stripe test keys are present (staging).\n\n## Scope\n\n- Two flows, tagged `@stripe`, skipped with a notice when `STRIPE_SECRET_KEY`does not start with`sk_test_`(never run them against live keys; refuse loudly if the key starts with`sk_live_`):\n  1. **Payout onboarding:** a fresh e2e host opens Payouts and starts onboarding; the test passes when the app redirects to a `connect.stripe.com`onboarding URL (the account was created). Do not fill in Stripe's hosted onboarding form. Cleanup deletes the test connected account through the Stripe API.\n  2. **Booking:** an e2e guest books an e2e unit with bookings switched on for the e2e tenant, pays on Stripe Checkout with the test card`4242 4242 4242 4242`, any future date, any CVC, and sees the confirmed booking; the host sees it under Bookings. The confirmation must arrive through the real webhook (wait for the visible confirmed state, up to 60 seconds).\n- Staging webhook: document in `docs/staging.md`how the owner adds a Stripe test-mode webhook endpoint for the staging preview URL (events the app handles, which secret goes where in Vercel Preview). If preview URLs change per deploy, use the stable branch alias of`develop`and say so.\n- The cleanup script from #327 also removes Stripe test objects it created (connected accounts with`e2e-`metadata), only in test mode.\n- In the`e2e`job on the local stack these flows skip (no Stripe keys in CI).\n\n## Out of scope\n\nLive mode, Stripe's hosted onboarding form, refunds, the production smoke test.\n\n## Acceptance\n\n- Locally without Stripe keys, the two flows report as skipped and the rest of the suite passes.\n- A unit test for the key guard:`sk_live_`refuses, missing skips,`sk_test_`runs.\n-`docs/staging.md` has the webhook steps.\n- Typecheck, lint, knip and all tests pass.\n"}`

## Chore Description

The payout bug (#295) reached production because every test mocks Stripe. This chore adds two Playwright
flows, tagged `@stripe`, that use the real Stripe API in **test mode**, on staging only:

1. **Payout onboarding:** a fresh e2e host opens Payouts, picks a country, presses "Set up payouts" and
   lands on `connect.stripe.com`. The hosted form is not filled in.
2. **Booking:** a guest books an e2e unit, pays on hosted Checkout with `4242 4242 4242 4242`, and sees
   "Your booking is confirmed" within 60 seconds, set by the real webhook. The host sees it under Bookings.

Around them: a key guard (`sk_live_` refuses, missing skips, `sk_test_` runs), a cleanup of the connected
accounts, the workflow wiring, and the owner's webhook steps in `docs/staging.md`.

#327 (suite, cleanup) and #328 (staging workflow) are both on the base branch.

### Decisions

- **Where the flows run.** They need an `sk_test_` key in the runner's `STRIPE_SECRET_KEY` **and** a remote
  target. The web server the suite starts locally has Stripe empty and bookings off
  (`e2e/support/web-server-env.ts`), and Stripe cannot reach its webhook, so a key in a local shell would
  only make the flows fail. Local runs always skip, with a reason that says so.
- **A live key stops the whole run.** `playwright.config.ts` evaluates the guard, so `sk_live_` (and the
  restricted `rk_live_`) throws before any test. The message never contains the key. Everything else that is
  not `sk_test_` skips.
- **The runner needs the key itself**, to choose skip or run, to mark the account and to clean up. It comes
  from a new, **optional** GitHub secret `STAGING_STRIPE_SECRET_KEY`. It must not join the required list in
  `scripts/check-staging-secrets.sh`: without it the rest of the suite still has to run.
- **The booking host is made bookable in the database.** `private.tenant_can_take_bookings` wants a linked
  account with transfers and payouts active, which needs the finished hosted form (out of scope). The booking
  charge is on the platform and never names the connected account, so the fixture writes a made-up account id
  and the two flags with the service role, as `tests/integration/booking.integration.test.ts` already does.
  This is a third, narrow use of that key in `e2e/support/`; the rule in `apps/web/AGENTS.md` is updated.
- **`e2e-` metadata.** The app puts only `tenant_id` in the account's metadata, and app code does not change
  for a test. The flow finds the account by `metadata.tenant_id` (which also proves it exists at Stripe)
  and adds `metadata.e2e = <tenant name>`. The cleanup matches that key, or the account's own e2e email
  (`isE2eEmail`), so an account whose test died before the marking is found too.
- **Cleanup stays in the cleanup script** (older than 7 days, as for the rest), so a failed run can still be
  looked at. The flow itself deletes nothing.
- **No schema, app source or dependency change.** `stripe` is already a dependency of `apps/web`.

## Relevant Files

Use these files to resolve the chore:

- `README.md`, `AGENTS.md`, `.adw/project.md`: overview, rules, profile. README's test table counts flows and
  test files, and its owner setup counts the staging secrets.
- `docs/conditional-docs.md`: matching entries are `apps/web/app_docs/e2e.md` and `docs/staging.md`; both get
  new conditions.
- `docs/staging.md`: sections 2 (web variables), 4 (Inngest), 5 (Stripe), 6 (GitHub secrets) and "When it
  fails" change.
- `.github/workflows/staging-e2e.yml`: passes the key to the test and cleanup steps.
- `turbo.json`: `web#e2e` runs in strict env mode; without `STRIPE_SECRET_KEY` in `passThroughEnv` the flows
  would silently skip on staging.
- `packages/dev-stack/src/staging-e2e.unit.test.ts`: contract tests of the workflow and `docs/staging.md`.
- `apps/web/AGENTS.md`: the service role exceptions and the e2e rules.
- `apps/web/app_docs/e2e.md`: the suite's documentation.
- `apps/web/app_docs/host-payouts-connect.md`, `apps/web/app_docs/guest-booking.md`: how both flows work.
- `apps/web/playwright.config.ts`: evaluates the guard, prints the notice.
- `apps/web/e2e/support/accounts.ts`: `createHostWithUnit`, `createUser`, `login`, `declineAnalytics`.
- `apps/web/e2e/support/target.ts`, `namespace.ts`, `web-server-env.ts`: target, names, and the local server
  env that already blanks `STRIPE_SECRET_KEY` (no change).
- `apps/web/e2e/guest-message.spec.ts`: the model for a flow with two browser contexts.
- `apps/web/scripts/e2e-cleanup.ts`, `e2e-cleanup-core.ts`, `e2e-cleanup-args.ts`: the cleanup to extend.
- `apps/web/src/app/dashboard/payouts/payouts-forms.tsx`, `src/lib/connect-onboarding.ts`,
  `src/app/book/[unitId]/page.tsx`, `pay-form.tsx`, `src/app/trips/[bookingId]/page.tsx`,
  `src/app/dashboard/bookings/page.tsx`: read only, for labels, roles and texts.
- `apps/web/src/lib/stripe-webhook.ts`, `stripe-connect-webhook.ts`: read only, the events the app handles.
- `apps/web/tests/e2e-support.unit.test.ts`: existing tests of the suite's helpers.

### New Files

- `apps/web/scripts/e2e-stripe-key.ts`: the pure key guard, shared by the suite and the cleanup.
- `apps/web/scripts/e2e-stripe-key.unit.test.ts`: its unit test.
- `apps/web/scripts/e2e-cleanup-stripe.ts`: selects and deletes the e2e connected accounts.
- `apps/web/scripts/e2e-cleanup-stripe.unit.test.ts`: its unit test, with a fake Stripe.
- `apps/web/e2e/support/stripe.ts`: the skip helper, the account marking, the Checkout form.
- `apps/web/e2e/stripe-payouts.spec.ts`: flow 1.
- `apps/web/e2e/stripe-booking.spec.ts`: flow 2.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. The key guard

- Create `apps/web/scripts/e2e-stripe-key.ts`:
  - `export type StripeDecision = { run: true; key: string } | { run: false; reason: string }`.
  - `decideStripeKey(key: string | undefined): StripeDecision`:
    - starts with `sk_live_` or `rk_live_`: throw `refusing a live Stripe key: STRIPE_SECRET_KEY must start
with sk_test_`. Never put any part of the key in the message.
    - starts with `sk_test_`: `{ run: true, key }`.
    - otherwise: `{ run: false, reason }`, with one reason for a missing or empty key and one for a value of
      another kind.
  - `decideStripeFlows(key, local: boolean): StripeDecision`: calls `decideStripeKey` **first**, so a live
    key is refused on a local target too, then turns a `run` into a skip when `local`, with the reason that
    the local app runs without Stripe.
- Create `e2e-stripe-key.unit.test.ts`: `sk_live_x` and `rk_live_x` throw, on a local and a remote target,
  and the error does not contain the key; `undefined`, `""`, `rk_test_x` and `whsec_x` skip with a reason;
  `sk_test_x` runs on a remote target and skips on a local one. Build the sample keys from short obvious
  placeholders, so `eslint-plugin-no-secrets` and secret scanners stay quiet.

### 2. Evaluate the guard in the Playwright config

- In `apps/web/playwright.config.ts`, after `loadTarget()`, call
  `decideStripeFlows(process.env.STRIPE_SECRET_KEY, target.local)`. A live key throws here.
- When it skips, print `[e2e] @stripe flows skipped: <reason>` once: only in the main process
  (`process.env.TEST_WORKER_INDEX === undefined`), because workers load the config too.

### 3. Fixtures

- `apps/web/e2e/support/accounts.ts`:
  - `createHostWithUnit` also returns `tenantId`.
  - Add `allowBookings(tenantId: string)`: with the service client, update `tenant` with
    `stripe_account_id: acct_e2e_<random>` (the column is UNIQUE, so use `randomUUID`),
    `stripe_account_transfers_active: true` and `stripe_account_payouts_enabled: true`. Filter on the id
    **and** on `.like("name", "e2e-%")`, select the id back, and throw unless exactly one row changed, so it
    can never touch a tenant outside the namespace.
  - Update the header comment, which says the service role only creates users and reads login codes.
- Create `apps/web/e2e/support/stripe.ts`:
  - `skipWithoutStripe()`: for `test.beforeEach`; loads the target, calls `decideStripeFlows` and
    `test.skip(!decision.run, reason)`, so the HTML report shows the reason too.
  - `markConnectedAccount({ tenantId, name, since })`: builds a `Stripe` client from the guarded key, lists
    accounts with `created: { gte }` (a minute before the test started, for clock skew), finds the one with
    `metadata.tenant_id === tenantId`, and updates its metadata with `e2e: name`. Throws when there is none.
    Import the metadata key name from `scripts/e2e-cleanup-stripe.ts` (step 6), so writer and cleanup agree.
  - `payOnCheckout(page)`: see step 5.

### 4. Flow 1: `apps/web/e2e/stripe-payouts.spec.ts`

- `test("a new host is sent to Stripe to set up payouts", { tag: "@stripe" }, ...)`, with
  `test.beforeEach(skipWithoutStripe)` and `test.setTimeout(180_000)`.
- Names from `testNames("payouts", testInfo.retry)`; `declineAnalytics(context)`; `createHostWithUnit(names)`.
- `page.goto("/dashboard/payouts")`, `login(page, names.hostEmail)`, wait for the heading "Payouts" and the
  status "Not set up".
- Choose Germany: `getByRole("combobox", { name: /Country of your bank account/ })`, then
  `getByRole("option", { name: "Germany" })`. Wrap opening and choosing in `expect(...).toPass()`: a click
  before hydration does nothing. The combobox must show "Germany" at the end.
- Click "Set up payouts" **once**, outside any retry loop, and wait with
  `page.waitForURL((url) => url.protocol === "https:" && url.hostname === "connect.stripe.com", { waitUntil: "commit" })`.
  If the page shows "Could not finish, try again", that is the #295 failure: the test must fail.
- Then `markConnectedAccount(...)`. Do not interact with Stripe's form.

### 5. Flow 2: `apps/web/e2e/stripe-booking.spec.ts`

- `test("a guest pays for a stay and the host sees the booking", { tag: "@stripe" }, ...)`, with the same skip
  and `test.setTimeout(240_000)`. Names from `testNames("booking", testInfo.retry)`, one browser context each
  for guest and host, as in `guest-message.spec.ts`.
- Set up: `createHostWithUnit`, `allowBookings(tenantId)`, `createUser(names.guestEmail)`.
- Stay: check-in 60 days from today (UTC), 2 nights, 2 guests. Bookings open at most 90 days ahead, and a
  stay this far away is normally cleaned up before the payout job looks at it. The unit costs 100 EUR a
  night, so the total is `€200.00`.
- Guest: `goto` `/book/<unitId>?from=...&to=...&guests=2`, `login`, wait for the heading "Confirm and pay",
  then click the button `Pay €200.00`. The hold is safe against a double press (one request id per page), so
  `toPass()` until the browser leaves for Checkout is fine; stop clicking while "Opening payment..." shows.
- `payOnCheckout(page)`:
  - Wait for the host `checkout.stripe.com`, and require `cs_test_` in the path **before** typing a card.
  - Fill "Card number", the expiry (`12 / 34`), "CVC" (`123`) and "Cardholder name" by role and accessible
    name. The email is prefilled by the app.
  - Country and postal code depend on the runner's IP address: select a fixed country when that field is
    there, and fill the postal code only when it is visible. Untick "Save my information" when it is ticked,
    because it asks for a phone number.
  - Click the pay button once.
- Wait for the return to `/trips/<id>` on the app's origin, then
  `expect(guest.getByRole("status").filter({ hasText: "Your booking is confirmed" })).toBeVisible({ timeout: 60_000 })`.
  Do not reload: `HoldRefresh` updates the page every 5 seconds. Nothing in the test may confirm the booking
  another way (no RPC, no service role write).
- Host: `goto("/dashboard/bookings")`, `login`, and expect one table row with `names.unit` and `€200.00`.
- Keep to the suite's rules: role, label or text, never CSS, never `waitForTimeout`.

### 6. Cleanup of the connected accounts

- Create `apps/web/scripts/e2e-cleanup-stripe.ts`:
  - `export const E2E_ACCOUNT_METADATA_KEY = "e2e"`.
  - A small structural type for the part of the Stripe client it uses (`accounts.list`, `accounts.del`), as
    `ConnectStripe` does, so the test injects a fake.
  - `cleanupE2eAccounts(stripe, { cutoff, prefix = E2E_PREFIX })`: refuse a prefix outside `e2e-`, as
    `cleanupE2e` does. List every account with `created: { lt: <cutoff in seconds> }` (100 per page, following
    `starting_after`), keep those whose `metadata.e2e` starts with the prefix or whose email passes
    `isE2eEmail(email, prefix)`, and only then delete. One failing delete does not stop the others. Return
    `{ accountsDeleted, errors }`; error lines carry the account id and Stripe's error code, never an email.
- `apps/web/scripts/e2e-cleanup.ts`:
  - Call `decideStripeKey(process.env.STRIPE_SECRET_KEY)` right after `assertCleanupAllowed`, **before**
    anything is deleted, so a live key stops the command with the database untouched.
  - With a test key, run the account cleanup with the same cutoff and add its count and errors to the output
    and the exit code. If the listing itself fails, report that as an error and still clean the database.
  - Without one, print that the connected accounts were skipped, and why.
- Create `e2e-cleanup-stripe.unit.test.ts`: deletes an account with `e2e-` metadata and one with only the e2e
  email; keeps a real host's account, one whose metadata is `not-e2e-x` and one with only a `tenant_id`;
  passes the cutoff as whole seconds; follows a second page; continues after a failing delete and reports it;
  refuses the prefix `""`.
- `e2e-cleanup-core.ts` does not change. A tenant with a confirmed booking can be deleted by the service role
  (`supabase/tests/booking.test.sql` proves the cascade).

### 7. Wiring: turbo and the staging workflow

- `turbo.json`: add `STRIPE_SECRET_KEY` to `web#e2e` `passThroughEnv`.
- `.github/workflows/staging-e2e.yml`:
  - `STRIPE_SECRET_KEY: ${{ secrets.STAGING_STRIPE_SECRET_KEY }}` in the env of the "End-to-end tests on the
    preview" step and of the cleanup step, nowhere else.
  - In `staging-e2e`, a step before the tests that prints
    `::notice title=Stripe flows skipped::Missing secret: STAGING_STRIPE_SECRET_KEY. See docs/staging.md.`
    when that secret is empty and the job is ready. Pass only `HAS_...: ${{ secrets... != '' }}` to it, never
    the secret, as the existing step does.
  - Update the header comment. Do not touch `scripts/check-staging-secrets.sh` or its flags.
- `.github/workflows/ci.yml` does not change: its `e2e` job has no Stripe key, so the flows skip there.
- `packages/dev-stack/src/staging-e2e.unit.test.ts`:
  - The workflow has the `STRIPE_SECRET_KEY: ${{ secrets.STAGING_STRIPE_SECRET_KEY }}` line exactly twice, and
    `turbo.json` passes `STRIPE_SECRET_KEY` to `web#e2e`. Add `$TURBO_ROOT$/turbo.json` to the inputs of
    `dev-stack#test`, or turbo serves a cached pass.
  - `docs/staging.md` names `STAGING_STRIPE_SECRET_KEY`, both webhook paths and all six events of step 8.

### 8. `docs/staging.md`: the webhook steps

- Section 5, Stripe, becomes a checklist, all in test mode:
  - [ ] Connect is enabled for the test account, as in step 0b of `docs/manual-test.md`.
  - [ ] A second bypass secret in the web project (section 3), used only by Stripe. The preview is protected and
        Stripe cannot send headers, so the secret goes into the endpoint URL. A separate one can be replaced
        without touching GitHub.
  - [ ] Two event destinations (Workbench, Webhooks, "Create an event destination"):

    | Events from        | URL                                                                                                                      | Events                                                                                                                                                      | Its signing secret goes to      |
    | ------------------ | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
    | Your account       | `https://host-issebya-web-git-develop-<scope>.vercel.app/api/stripe/webhook?x-vercel-protection-bypass=<secret>`         | `checkout.session.completed`, `checkout.session.expired`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted` | `STRIPE_WEBHOOK_SECRET`         |
    | Connected accounts | `https://host-issebya-web-git-develop-<scope>.vercel.app/api/stripe/connect-webhook?x-vercel-protection-bypass=<secret>` | `account.updated`                                                                                                                                           | `STRIPE_CONNECT_WEBHOOK_SECRET` |

  - [ ] Put both `whsec_` values into the web project, environment Preview only, then redeploy `develop`.
  - Say plainly: every deploy also gets a URL of its own, so use the **branch URL of `develop`**, which stays
    the same and always shows the newest build. Do not add `x-vercel-set-bypass-cookie`: it answers with a
    redirect, and Stripe counts a redirect as a failed delivery.
- Section 2, web table: the two webhook secrets are no longer "Unset until issue #329" but the signing secrets
  of section 5.
- Section 4: the last sentence says the suite does not need the background jobs. The booking flow does: the
  web app hands the webhook to the agent through Inngest, so the `develop` environment must be active and the
  agent synced.
- Section 6: a separate paragraph for the optional sixth secret `STAGING_STRIPE_SECRET_KEY` (the same test key
  as on Preview; the cleanup must see the same Stripe account). Without it the two flows skip with a notice and
  everything else runs. "All five secrets" stays true for the rest.
- Section 1: one run now sends about 6 login emails, plus the booking emails. 30 per hour is still enough.
- "When it fails", new entries:
  - "refusing a live Stripe key": replace the secret with a test key.
  - "Could not finish, try again" on Payouts: the web project's log has `[connect] could not start the
onboarding` with Stripe's code.
  - "Online booking is not open yet": the bookings switch of section 1 or `BOOKINGS_ENABLED` of section 2.
  - The trip page stays on "Waiting for payment confirmation": look at the event's deliveries in Stripe. 401 is
    the bypass secret, 400 the signing secret, 500 a missing signing secret or Inngest. If it was delivered,
    look at the `stripe-booking-event` run in Inngest.
  - Stripe shows a captcha or a changed form: see the Notes of this plan; the app may be fine.
  - A run for a branch other than `develop`: `WEB_APP_URL` and the endpoints point at `develop`, so the guest
    returns there without a session and the booking flow fails.

### 9. Other documentation

- `apps/web/app_docs/e2e.md`: this plan under Specifications, two rows in the flow table (staging only), the
  new files, `STRIPE_SECRET_KEY` in the variable table with the guard's three outcomes, the marking and the
  account cleanup, `allowBookings` under Users, the new unit tests, and how to run only these flows on
  staging (`--grep @stripe`). Correct "It uses no paid service, and no secret on the local stack" only as far
  as needed: Stripe test mode is free.
- `apps/web/AGENTS.md`: `e2e/support/` also marks an `e2e-` tenant as ready for bookings. A flow that needs
  Stripe is tagged `@stripe` and calls `skipWithoutStripe`; never a live key.
- `.adw/project.md`: the E2E text says that the `@stripe` flows always skip locally and that no Stripe key is
  ever passed to them by hand.
- `README.md`: the end-to-end row (5 flows, two of them on staging only), the changed test file counts, and
  the optional Stripe secret next to the five staging secrets.
- `docs/conditional-docs.md`: extend the entries of `apps/web/app_docs/e2e.md` (the `@stripe` flows, the key
  guard, the account cleanup) and `docs/staging.md` (the staging Stripe webhooks).

### 10. Validate

- Run every command under `Validation Commands`, in order.
- In the E2E output, check that both `@stripe` tests are listed as skipped, that the skip notice is printed
  once, and that the three existing flows pass.
- Do not run the flows against Stripe or staging, do not start `staging-e2e.yml`, and do not run
  `e2e:cleanup` against anything hosted. Say in the report that the two flows themselves were not executed.

## Test Coverage

- **Unit** (`apps/web/scripts/e2e-stripe-key.unit.test.ts`): the guard. Catches a change that lets a live key
  through or runs the flows without a key.
- **Unit** (`apps/web/scripts/e2e-cleanup-stripe.unit.test.ts`): which accounts are deleted. Catches a cleanup
  that would delete an account that is not e2e data, or that misses its own.
- **Unit** (`packages/dev-stack/src/staging-e2e.unit.test.ts`): the key reaches the test and cleanup steps
  through turbo, and the webhook steps name every handled event. Catches flows that silently skip on staging.
- **E2E** (`apps/web/e2e/stripe-payouts.spec.ts`): the real accounts API accepts what we send. Nothing catches
  this today; it is the #295 failure.
- **E2E** (`apps/web/e2e/stripe-booking.spec.ts`): Checkout, the signed webhook, Inngest and the database
  confirm a booking together. Today every part is tested with a fake neighbour.
- Both E2E flows skip in the test phase and in CI. They run for the first time on staging, once the owner has
  done the new steps.
- No pgTAP or integration test: no schema change, and the database part of the cleanup is unchanged and covered.

## Validation Commands

Execute every command to validate the chore is complete with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./packages/dev-stack` - types of the specs, scripts and tests
- `yarn turbo run lint --filter=./apps/web --filter=./packages/dev-stack` - lint, including the no-secrets rule
- `yarn prettier --check .` - format, including the Markdown tables
- `yarn knip` - no unused export or file among the new helpers
- `yarn check:em-dash` - the character rule (tracked files only, so run it after `git add`)
- `actionlint .github/workflows/staging-e2e.yml` - the changed workflow
- `yarn turbo run test --filter=./apps/web --filter=./packages/dev-stack` - the guard, the cleanup and the staging contract tests
- `yarn turbo run build --filter=./apps/web --filter=./packages/dev-stack` - the app still builds
- `yarn supabase start` - the local stack the E2E suite needs (reuses a running one)
- `set -a; . ./.ports.env; set +a; E2E_BASE_URL="http://localhost:$PORT" yarn workspace web e2e` - last, never next to a build: 3 flows pass, 2 are skipped

## Notes

- **Main risk: Stripe does not support this kind of test.** Its page on automated testing says that Checkout
  has security measures that prevent automated testing, and recommends mocks. The issue asks for the real page,
  and a few runs per release are little traffic, but a captcha can turn the booking flow red while the app is
  fine. If that happens often, the owner should decide before `staging-e2e` becomes a required check. Do not
  add stealth plugins or any other way around the protection.
- **Unverified until the first staging run**, because no key is available here: the accessible names on Checkout
  (step 5), and that Stripe accepts the metadata update on an account after its onboarding link was made
  (step 3). Say so in the pull request. If the update is refused, the cleanup still finds the account by email
  when Stripe returns it.
- Test payments cannot be deleted in Stripe. They stay in the test account and cost nothing.
- The cleanup runs only with the staging workflow. If more than 60 days pass between two releases, the payout
  job tries to pay the made-up account, fails three times and marks the transfer failed. That is harmless and
  happens on staging only.
- A connected account Stripe created also triggers `account.updated`, and the link job links it to the e2e
  tenant. The flow does not wait for that; hosted onboarding is out of scope.
- The app itself refuses a live key too (`stripeClient` in `src/lib/stripe.ts`), so the runner's guard is a
  second barrier.
- Commits: scope `web` for changes only in `apps/web`, no scope for the workflow, root and docs changes. No
  `Co-Authored-By` line.
