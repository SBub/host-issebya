# Bug: Stripe refuses connected accounts created with `type: "express"`

## Metadata

issue_number: `295`
adw_id: `e50d7eee`
issue_json:

````json
{
  "number": 295,
  "title": "Payouts: create Stripe connected accounts with controller properties, not type express (production blocked)",
  "body": "## Why (production is blocked)\n\nOn production, a host who clicks **Set up payouts** on `/dashboard/payouts` sees \"Could not finish, try again\". The web log shows Stripe refusing the account:\n\n```\n[connect] could not start the onboarding\nerror: StripeInvalidRequestError\nmessage: You tried to create an Accounts v1 connected account using the legacy `type` field with your platform as the losses collector. Use Accounts v2, remove `type`, and set `losses_collector` to `stripe`, then retry your request.\n```\n\nWithout a payout account no unit can be booked, so the whole M4 booking flow is blocked in production.\n\n`apps/web/src/lib/connect-onboarding.ts` creates the account with `type: \"express\"`. Stripe no longer accepts that on our platform.\n\n## Scope\n\n- In `createConnectAccount` (`connect-onboarding.ts`), remove `type: \"express\"` and use controller properties instead (Accounts v1, same API version, smallest change):\n  ```ts\n  controller: {\n    losses: { payments: \"stripe\" },\n    fees: { payer: \"application\" },\n    stripe_dashboard: { type: \"express\" },\n    requirement_collection: \"stripe\",\n  },\n  ```\n  Keep `country`, `email`, `capabilities.transfers`, `metadata.tenant_id` and the idempotency key as they are. This exact shape was checked by hand in Stripe test mode: the account was created (controller.type `application`, dashboard `express`) and then deleted.\n- Check that everything that reads the account still works with no `type` field: onboarding links (`account_onboarding`), the Express login link (`createLoginLink` needs `stripe_dashboard.type = express`, which we keep), the `account.updated` webhook and the refresh job. Fix any code that reads `account.type`.\n- Update the unit tests and the Stripe mock fixtures that expect `type: \"express\"`.\n- Update docs that say \"Express account\" where they describe how the account is created (keep the word Express where it means the Express dashboard).\n\n## Out of scope\n\nNo move to Accounts v2. No change to fees, charges or payouts. No database changes.\n\n## Acceptance\n\n- The unit test for `createConnectAccount` asserts the request has no `type` and has the controller block above.\n- Typecheck, lint, knip and all tests pass.\n- After merge and release, a host on production can click Set up payouts and reach Stripe's hosted onboarding (checked by the owner after the release).\n"
}
````

## Bug Description

On production, an owner who picks a country and clicks **Set up payouts** on `/dashboard/payouts` sees "Could not finish, try again". The web log has `[connect] could not start the onboarding` with a `StripeInvalidRequestError`: Stripe refuses an Accounts v1 account created with the legacy `type` field while the platform is the losses collector.

- Expected: the account is created and the owner is redirected to Stripe-hosted onboarding.
- Actual: `accounts.create` fails, no account exists, the tenant is never bookable, so the M4 booking flow is blocked.

## Problem Statement

`accounts.create` must describe the connected account in a form Stripe accepts on our platform, while keeping Stripe-hosted onboarding, the Express dashboard login link, the readiness sync and the idempotency key unchanged.

## Solution Statement

In `apps/web/src/lib/connect-onboarding.ts`, replace `type: "express"` with this controller block, in both the `ConnectStripe` parameter type and the call (Accounts v1, same API version):

```ts
controller: {
  losses: { payments: "stripe" },
  fees: { payer: "application" },
  stripe_dashboard: { type: "express" },
  requirement_collection: "stripe",
},
```

`country`, `email`, `capabilities.transfers`, `metadata.tenant_id` and the idempotency key stay as they are. Nothing that reads the account needs a code change (see Root Cause Analysis). The unit test and the wording of the docs and comments follow the new request.

The issue calls the function `createConnectAccount`; in the code it is `createExpressAccount`. Keep the existing name: the account still has the Express dashboard, and a rename would touch `actions.ts` and its tests for no behaviour.

## Steps to Reproduce

1. On production, log in as an owner whose tenant has no Stripe account and open `/dashboard/payouts`.
2. Pick a country and click **Set up payouts**.
3. See "Could not finish, try again"; the web log has the `StripeInvalidRequestError` above.

This run cannot reproduce it against Stripe (no dev server, no live key). The unit test shows the refused request shape instead.

## Root Cause Analysis

`createExpressAccount` sends `type: "express"`. That legacy value implies that the platform is liable for the connected account's losses (`controller.losses.payments = "application"`), and Stripe no longer accepts this combination on our platform. `startOnboarding` catches the error, logs it and returns the generic text. Controller properties replace `type` (the two must not be sent together) and state that Stripe collects the losses.

Readers of the account, checked while planning; none reads `account.type`:

- `createOnboardingLink`: uses only the account id; its `type: "account_onboarding"` is the link type and stays.
- `createDashboardLink` (`accounts.createLoginLink`): needs an account with the Express dashboard, kept by `controller.stripe_dashboard.type = "express"`.
- `normalizeConnectEvent` (`apps/web/src/lib/stripe-connect-webhook.ts`): reads id, metadata, capabilities, payouts, details and requirements. Its `event.type` is the Stripe event type.
- `accountReadiness` and `retrieveAccount` (`apps/guest-communication-agent/src/connect/stripe-connect-account.ts`): read the same fields.
- The `accountUpdated` fixture (`apps/web/src/testing/stripe-events.ts`) has no account `type`, so it needs no change.

## Relevant Files

Use these files to fix the bug:

- `apps/web/src/lib/connect-onboarding.ts`: the `ConnectStripe` type and the `accounts.create` call. The fix.
- `apps/web/src/lib/connect-onboarding.unit.test.ts`: asserts the exact request; the only test that expects `type: "express"`.
- `apps/web/src/app/dashboard/payouts/actions.ts`: calls the function; one comment describes the creation.
- `apps/guest-communication-agent/src/connect/stripe-connect-account.ts`: one header comment describes the creation; no code change.
- `apps/web/app_docs/host-payouts-connect.md`: the feature doc of this flow (matched in `docs/conditional-docs.md`: "When changing `/dashboard/payouts`, Connect onboarding or `/api/stripe/connect-webhook`").
- `docs/design/multi-tenant.md`: the "As built in M4.2" note says hosts use Stripe Express accounts.
- `README.md`: the "Payouts with Stripe Connect" bullet and the Payments row of the stack table.
- `AGENTS.md`, `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`: rules to follow.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Make the unit test describe the accepted request

- In `apps/web/src/lib/connect-onboarding.unit.test.ts`, test "creates a transfers-only Express account keyed by the tenant": rename it to "creates a transfers-only account with controller properties keyed by the tenant", and in the expected params replace `type: "express"` with the controller block above. Keep every other expected value.
- In the same test, also assert that the first argument of the call does not have the property `type`, with the same `mock.calls` cast as "leaves out a missing email" and `not.toHaveProperty("type")`.
- Run `yarn workspace web vitest run src/lib/connect-onboarding.unit.test.ts` and see this test fail on the unfixed code.

### 2. Create the account with controller properties

- In `apps/web/src/lib/connect-onboarding.ts`, in `ConnectStripe.accounts.create` params, replace `type: "express"` with literal types:
  ```ts
  controller: {
    losses: {
      payments: "stripe";
    }
    fees: {
      payer: "application";
    }
    stripe_dashboard: {
      type: "express";
    }
    requirement_collection: "stripe";
  }
  ```
- In `createExpressAccount`, replace `type: "express"` with the controller block. Change nothing else in the request or its options.
- Update the comment above the function: an account with the Express dashboard that receives transfers only, created with controller properties because Stripe refuses the legacy `type` with the platform as losses collector (issue #295). Keep the `metadata.tenant_id` sentence.
- Run the test from step 1 again and see it pass.

### 3. Confirm that nothing reads the account type

- Run `git grep -nE "account\.type|type: \"express\"" -- apps packages`. The only hits allowed are `stripe_dashboard: { type: "express" }` in `connect-onboarding.ts` and its test. Fix any other hit.

### 4. Update the wording where it describes how the account is created

- `apps/web/src/app/dashboard/payouts/actions.ts`, comment above `startOnboarding`: "Express account" becomes "connected account". Leave the "Stripe Express dashboard" comment.
- `apps/guest-communication-agent/src/connect/stripe-connect-account.ts`, header comment: "Express account" becomes "connected account". Comment only.
- `apps/web/app_docs/host-payouts-connect.md`:
  - Add this plan to the Specifications list.
  - Overview: "a Stripe Connect Express account" becomes a Stripe connected account with the Express dashboard.
  - Flows, Onboarding: say that the action creates a connected account with controller properties, name the four values, and say that the legacy `type` is not sent because Stripe refuses it on our platform (issue #295).
  - Leave the title, the "Express login link" line and the manual step that enables Connect in the Stripe dashboard.
- `docs/design/multi-tenant.md`, "As built in M4.2": hosts use Stripe connected accounts with the Express dashboard, created with controller properties since issue #295 (Stripe collects losses and requirements, the platform pays the fees), with only the `transfers` capability requested.
- `README.md`: in the payouts bullet "a Stripe Express account" becomes "a Stripe account"; in the stack table "Express accounts" becomes "connected accounts with the Express dashboard". Prettier realigns the table.
- Do not change `docs/manual-test.md` (it names an option in the Stripe dashboard), older files in `specs/`, or the comment in the applied migration `20261218011712_stripe_connect_account.sql`.
- No new entry in `docs/conditional-docs.md`: the existing `host-payouts-connect.md` entry covers this flow.

### 5. Browser coverage

- None. The page, its texts and its redirects do not change, the profile has no E2E suite and `web` must not be started. The only observable difference is Stripe's answer. The reviewer checks the diff and the test output.

### 6. Validate

- Run every command under `Validation Commands`.

## Test Coverage

- Unit (`*.unit.test.ts`, Vitest), `apps/web/src/lib/connect-onboarding.unit.test.ts`: the request has the exact controller block and no `type`. It fails on the unfixed code and catches a return to the legacy field or a changed controller value.
- The existing tests for the idempotency key, the missing email, the onboarding link, the login link, the webhook and the agent job stay unchanged and guard the rest.
- No unit test proves that Stripe accepts the request. The issue records a manual test mode check of this exact shape, and the owner checks production after the release.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn workspace web vitest run src/lib/connect-onboarding.unit.test.ts`: the regression test; fails after step 1, passes after step 2.
- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent`: the request type still fits the real Stripe client passed in `actions.ts`.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent`: lint rules.
- `yarn prettier --check .`: formatting, the README table included.
- `yarn knip`: no dead code.
- `yarn check:em-dash`: no forbidden character in tracked files.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent`: all unit tests, the webhook and Connect job included.
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent`: both apps build.

The database commands are not needed: `supabase/` does not change.

## Notes

- No new library, environment variable or migration.
- The idempotency key stays the same, so a host who failed in the same 10-minute UTC window just before the release gets a Stripe idempotency error (same key, other parameters) until the next window. When checking production, wait up to 10 minutes after the last failed attempt.
- Accounts that already exist (test mode) are not changed; a linked tenant keeps reusing its account.
- Acceptance after the release, by the owner: click **Set up payouts** on production and reach Stripe's hosted onboarding.
- Out of scope: Accounts v2, fees, charges, payouts, database changes.
