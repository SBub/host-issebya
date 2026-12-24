# Host payouts: Stripe Connect Express onboarding (test mode) and payouts after check-out

**Specifications:**

- specs/issue-161-adw-a0bc7aa8-sdlc_planner-stripe-connect-host-payouts.md
- specs/issue-165-adw-c209992a-sdlc_planner-host-transfers-after-checkout.md
- specs/issue-200-adw-9e0fc7ce-sdlc_planner-m4-follow-up-hardening.md
- specs/issue-241-adw-b31448cc-sdlc_planner-fix-connect-account-idempotency-replay.md
- specs/issue-263-adw-94c3ecfe-sdlc_planner-platform-fee-payout-preview.md
- specs/issue-295-adw-e50d7eee-sdlc_planner-connect-account-controller-properties.md

Issue #161 (M4.2). Design: `docs/design/multi-tenant.md` D4, D5 and section 8 "Payouts".

## Overview

An owner creates a Stripe connected account with the Express dashboard for the tenant from
`/dashboard/payouts`, finishes Stripe-hosted onboarding and then sees whether payouts are ready.
Guests cannot book yet: M4.3 uses the bookable rule below to decide whether a unit takes paid
bookings.

## Why web hands off to the agent

- `apps/web/src` never uses the service role key (D4). It calls Stripe with the secret key (create
  the account, Account Links, login links), verifies the Connect webhook signature and sends
  Inngest events. It never writes the tenant.
- The agent reads the account from Stripe and writes with the service role through
  `public.apply_stripe_account_state`, because Connect is a cross-tenant system job, like billing
  (`apps/web/app_docs/host-billing.md`).

## Data model

Migration `supabase/migrations/20261218011712_stripe_connect_account.sql`.

- `tenant` gains five readiness columns of the linked account:
  - `stripe_account_transfers_active` boolean, default false: the `transfers` capability is
    `active`.
  - `stripe_account_payouts_enabled` boolean, default false: Stripe pays out to the bank account.
  - `stripe_account_details_submitted` boolean, default false: the host finished onboarding.
  - `stripe_account_disabled_reason` text, null: Stripe's `requirements.disabled_reason`.
  - `stripe_account_synced_at` timestamptz, null: the as-of time of the newest applied state.
- Only the service role writes them (and `stripe_account_id`). Members read them through the
  tenant select policy; `authenticated` may update only `tenant.name`, so an owner update of any of
  them fails with `42501`.
- `stripe_event` gains the outcome `unknown_account` and now also records the `account.updated`
  events of Connect accounts.

## apply_stripe_account_state

`public.apply_stripe_account_state(event_id, as_of, account_id, tenant_hint, transfers_active,
payouts_enabled, details_submitted, disabled_reason)`, service role only, one transaction, returns
one outcome:

- `duplicate`: the `event_id` is already in `stripe_event` with an outcome; nothing changes. Since
  issue #200 an event recorded by `public.receive_stripe_connect_event` and not finished yet (null
  outcome) is applied, not a duplicate. A null `event_id` (an API read by the link or refresh job)
  is not deduplicated or recorded.
- `unknown_account`: no tenant is linked to the account and the hint links nothing.
- `stale`: `as_of` is strictly older than the stored `stripe_account_synced_at`; an equal `as_of`
  applies.
- `applied`: the five readiness columns are written (`stripe_account_synced_at = as_of`).

Rules:

- The tenant is looked up by `stripe_account_id` and locked (`for update`), so every state of one
  account is serialised.
- `tenant_hint` (our own `metadata.tenant_id`) links the account only to a tenant whose
  `stripe_account_id` is null. A linked tenant is never relinked.
- After the hint update matched nothing, the tenant is looked up by `stripe_account_id` again: a
  concurrent call may have linked the account while this one waited on the row lock (as in issue
  #85 for billing). So the link job and a webhook for the same new account never lose the event as
  `unknown_account`.
- A null `as_of` or `account_id` raises `22004`; the whole call rolls back, including the
  `stripe_event` row.

Issue #200 (`20261218091552_m4_follow_up_hardening.sql`) adds two service-role-only functions
around it:

- `public.receive_stripe_connect_event(event_id, account_id)`: records the event id before the
  Stripe read. `received` for a new id or one whose earlier attempt did not finish (a row with a
  null outcome is received again), `duplicate` for a finished one.
- `public.fail_stripe_connect_event(event_id)`: ends a received event with the outcome `failed`
  (`stripe_event_outcome_check` gains it); a later redelivery is `duplicate`.

## Platform fee

- 10 percent of the price the guest sees, taken from the host's side (issue #263). The rate is
  `private.platform_fee_bps()` (1000 basis points); signed-in users read it through
  `public.platform_fee_bps()`.
- `create_booking_hold` snapshots `floor(total_cents * bps / 10000)` into
  `booking.platform_fee_cents`. A later rate change never touches an existing booking; bookings made
  before the fee was turned on keep 0.
- The transfer to the host is `total_cents - platform_fee_cents`, computed by the database.
- Stripe's processing fees are paid by the platform, out of its fee.
- Hosts see the fee while they set a price: `apps/web/app_docs/host-content-edits.md`.

## Bookable rule

- `private.tenant_can_take_bookings(tenant_id)`: true when the tenant has a linked account whose
  transfers capability is active and whose payouts are enabled; false for an unknown tenant.
  Service role only.
- `public.tenant_bookings_ready(tenant_id)`: a `security definer` wrapper for members of the
  tenant; `null` for a non-member, so a non-member learns nothing. The Payouts page shows its
  answer and never recomputes the rule (`src/lib/connect.ts`).

## Flows

- Onboarding ("Set up payouts", `startOnboarding` in `src/app/dashboard/payouts/actions.ts`): the
  tenant comes from the session, never from the form. An unlinked tenant needs a country; the
  action creates a connected account (`src/lib/connect-onboarding.ts`) with only the `transfers`
  capability requested, `metadata.tenant_id` and the idempotency key
  `connect-account-<tenant_id>-<10-minute UTC bucket>` (see Idempotency keys). The account is
  described with controller properties: `losses.payments = "stripe"`,
  `fees.payer = "application"`, `stripe_dashboard.type = "express"` and
  `requirement_collection = "stripe"`. The legacy `type` is not sent, because Stripe refuses it on
  our platform (issue #295). A linked tenant
  reuses its account and the country is ignored. It then sends `connect/account.link`, creates a
  fresh Account Link (`account_onboarding`, never cached or logged) and redirects to Stripe. A
  failed Stripe call is logged as `[connect] <what>` with `tenant_id`, the error type and, for a
  Stripe error, Stripe's `message`, `code` and `request_id` (issue #240); never the headers, the
  raw response or the request params.
- Return (`/dashboard/payouts/return`, `return/page.tsx`): sends `connect/account.refresh`, shows
  "Checking with Stripe" and goes back to `/dashboard/payouts` after five seconds. It never writes
  the tenant. An expired Account Link returns to `/dashboard/payouts?refresh=1`, which asks the
  owner to continue the setup.
- Link and refresh job `stripe-connect-account`
  (`apps/guest-communication-agent/src/connect/stripe-connect-account.ts`): for a refresh it loads
  the tenant's `stripe_account_id` (none ends as `not_linked`, nothing read or written). It
  retrieves the account from Stripe, checks that `metadata.tenant_id` is the tenant (a mismatch is
  logged and non-retriable, the account is never linked), then applies it with `event_id = null`,
  `as_of` = the retrieval time and `tenant_hint` = the tenant. Since issue #200 an account Stripe
  will never return (see below) throws a `NonRetriableError` (`[connect] account unavailable`,
  logged with Stripe's code only).
- Signed events: `POST /api/stripe/connect-webhook` (`src/app/api/stripe/connect-webhook/route.ts`,
  logic in `src/lib/stripe-connect-webhook.ts`) verifies the raw body with
  `STRIPE_CONNECT_WEBHOOK_SECRET`. Only `account.updated` is handled; another type is 200 `ignored`,
  a bad signature 400, a missing secret or a failed send 500. It sends `connect/account.updated`
  with ids and readiness only (never the raw payload, bank or identity data). The agent's
  `stripe-connect-event` job treats it as a signal only. Since issue #200 it first records the
  event id (`receive_stripe_connect_event`, step `receive`); `duplicate` returns at once, without
  a Stripe call. It then reads the account from Stripe (`accounts.retrieve`, step `retrieve`),
  keeps the metadata tenant check (a set `tenant_hint` that differs from `metadata.tenant_id` is
  logged, the event is ended with `fail_stripe_connect_event` and the job stops non-retriable),
  and applies the fetched state with the Stripe event id and `as_of` = the fetch time in
  milliseconds. `retrieveAccount` stamps `retrievedAt` before `accounts.retrieve`, so `as_of` is
  never later than the state it describes. A permanent Stripe error (HTTP 403 or 404, a
  permission error, code `resource_missing` or `account_invalid`) is returned as unavailable: the
  event job calls `fail_stripe_connect_event` (step `fail`) and returns `failed` instead of
  failing every redelivery; a retriable error (rate limit, outage, network) still throws and the
  event stays received.
  The payload's readiness flags and `created` (whole seconds) are never applied, so a newer event
  in the same second as an API read, or two same-second events in the wrong order, still end on
  Stripe's current state (issue #194).
- Both jobs log `stale` and `unknown_account`, treat invalid data as non-retriable and throw on a
  database error so Inngest retries. The readiness mapping (only an active `transfers` capability
  counts) is the same in the webhook and the agent (`accountReadiness`).
- "Open Stripe dashboard" creates an Express login link on click; it is never stored or logged.

## Inngest events and ids

Names and data shapes live in `apps/web/src/lib/connect-events.ts` and
`apps/guest-communication-agent/src/connect/events.ts`; change both together.

| Event                     | Sent by                           | Inngest id                                 |
| ------------------------- | --------------------------------- | ------------------------------------------ |
| `connect/account.link`    | `startOnboarding`                 | `connect-link-<tenant_id>-<account_id>`    |
| `connect/account.refresh` | "Refresh status", the return page | `connect-refresh-<tenant_id>-<UTC minute>` |
| `connect/account.updated` | `/api/stripe/connect-webhook`     | `stripe-<evt_id>`                          |

- `stripe-connect-account` (link and refresh): concurrency `limit: 1`, key `event.data.tenant_id`.
- `stripe-connect-event` (`account.updated`): concurrency `limit: 1`, key `event.data.account_id`;
  steps `receive`, `retrieve`, then `apply` (or `fail` for an account Stripe will never return or
  a metadata mismatch, issue #200), so a replay applies the same `as_of`.

## Idempotency keys

- Account create: `connect-account-<tenant_id>-<bucket>`, where the bucket is the UTC
  `YYYYMMDDHHmm` of the press rounded down to 10 minutes (for example
  `connect-account-<tenant_id>-202612180900`). Two presses in the same window share the key, so a
  double "Set up payouts" is one account. Stripe caches a failed create under its key for 24 hours
  and replays the failure, so a single per-tenant key blocked every retry for a day. The bucket
  limits that to 10 minutes (issue #241).
- Webhook: the Stripe event id, stored in `stripe_event` before the Stripe read (a redelivered
  finished event is `duplicate` and never calls Stripe).
- Inngest: the event ids above.

## Environment

- `apps/web` (see `apps/web/.env.example`), server only, never `NEXT_PUBLIC_`:
  `STRIPE_SECRET_KEY` (test mode key) and `STRIPE_CONNECT_WEBHOOK_SECRET`. `src/lib/stripe.ts`
  splits `stripeKeyEnv()` (secret key and `WEB_APP_URL`) from `stripeEnv()` (adds
  `STRIPE_PRICE_PRO`), so Connect does not need the billing price.
- `apps/guest-communication-agent` (see its `.env.example`): `STRIPE_SECRET_KEY`. `agentStripe()`
  (`src/stripe/client.ts`) accepts only `sk_test_` or `rk_test_` keys, and its error never prints
  the key.
- The allowed countries are the code constant `CONNECT_COUNTRIES` in `apps/web/src/lib/connect.ts`,
  not an environment variable.

## Payouts page

- `/dashboard/payouts` (`src/app/dashboard/payouts/`): owner only. Staff and visitors are sent away
  (`loadPayoutsTenant`, also used by every action) and see no "Payouts" link.
- Status sentence (`payoutsStatusText`): "Not set up", "Ready to receive payouts" (when
  `tenant_bookings_ready` is true) or "Stripe needs more information: ..." with plain words for the
  disabled reason.
- Not linked: a country select ("Country of your bank account") and "Set up payouts".
- Linked and not ready: "Continue setup" (a fresh onboarding link) and "Refresh status".
- Linked with details submitted: "Open Stripe dashboard". When ready, the onboarding form is
  hidden.
- A failed Stripe call shows "Could not finish, try again"; "Refresh status" shows "Checking with
  Stripe. Reload the page in a moment."
- Recent payouts (issue #165, `recent-transfers.tsx`): under the heading "Recent payouts" with the
  note "Stripe sends the money to your bank on its own schedule.", a table (Booking: unit and
  stay dates; Amount; Sent: the UTC day of `transferred_at`), newest first, or "No payouts yet."
  `loadRecentTransfers` (`src/lib/payout-transfers.ts`) reads the 20 latest bookings with
  `transfer_status = 'transferred'` through RLS with the user's session. It filters on the owner's
  `tenant_id` on purpose: RLS returns every tenant the user is a member of, and this page shows
  the owner's one tenant. A failed load goes to `failOnDbError` ("Could not load the recent
  payouts").

### Payout column on `/dashboard/bookings`

The host's booking list has a Payout column (issue #165). `payoutText` in
`src/lib/booking-lists.ts` picks the first that applies:

| Booking                                                                     | Text                                                  |
| --------------------------------------------------------------------------- | ----------------------------------------------------- |
| `transfer_status = 'transferred'` with amount and `transferred_at`          | "Sent <date>, <amount>" (UTC day of the transfer)     |
| payment `refund_pending` or `refunded`                                      | "Not paid out (refunded)"                             |
| `cancelled`                                                                 | "Not paid out"                                        |
| `transfer_status = 'skipped'`, `transfer_last_error` `refunded_outside_app` | "Not paid out (refunded)" (issue #200)                |
| `transfer_status = 'skipped'`, `transfer_last_error` `disputed`             | "Not paid out (disputed)" (issue #200)                |
| any other `transfer_status = 'skipped'`                                     | "Nothing to pay out"                                  |
| `transfer_status = 'failed'`                                                | "Payout problem, we are looking into it" (issue #200) |
| `confirmed`, `transfer_status = 'none'` with `transfer_last_error`          | "Waiting for your Stripe setup"                       |
| any other `confirmed`                                                       | "After check-out"                                     |
| hold or expired                                                             | empty                                                 |

For a confirmed booking skipped as `refunded_outside_app` or `disputed`, the booking page
(`/dashboard/bookings/<id>`) hides the cancel action (`canCancel`, `isRefundedOutsideApp`) and
shows "This booking was refunded or disputed in Stripe. Handle it in the Stripe dashboard."
(`cancel_booking_by_host` refuses it with P0001 `refunded_outside_app`, issue #217).

The booking page's History (`eventText` in `src/lib/booking-detail.ts`) names the two issue #200
events: `transfer_skipped` reads "Not paid out: refunded or disputed in Stripe" and
`transfer_failed` reads "Payout problem, we are looking into it" (`PAYOUT_FAILED_TEXT`, shared
with `payoutText`).

The transfers themselves are made by the agent's hourly `booking-transfers` job; see
`apps/guest-communication-agent/app_docs/booking-transfers.md`,
`supabase/app_docs/booking-schema.md` and `docs/design/multi-tenant.md` D5.

## Tests

- pgTAP: `supabase/tests/stripe_connect.test.sql` (columns, service role only writes, owner
  `42501`, outcomes, never relink, stale and equal `as_of`, `22004` rollback, bookable rule and
  member wrapper) and `supabase/tests/stripe_connect_concurrent.test.sql` (dblink: the link job and
  a webhook for the same new account in both orders both apply).
- Web unit: `src/lib/connect.unit.test.ts`, `src/lib/connect-events.unit.test.ts`,
  `src/lib/connect-onboarding.unit.test.ts`, `src/lib/stripe-connect-webhook.unit.test.ts`,
  `src/app/api/stripe/connect-webhook/route.unit.test.ts`,
  `src/app/dashboard/payouts/actions.unit.test.ts`, `src/lib/stripe.unit.test.ts`,
  `src/lib/routes.unit.test.ts` and `src/lib/permissions.unit.test.ts` (fixtures in
  `src/testing/stripe-events.ts`).
- Web DOM: `src/app/dashboard/payouts/payouts-status.dom.test.tsx`.
- Payouts after check-out (issue #165): `src/lib/payout-transfers.unit.test.ts` (parsing, the
  `tenant_id` and `transferred` filters, a failed load), `src/app/dashboard/payouts/recent-transfers.dom.test.tsx`
  (empty state, a listed transfer), the `payoutText` and transfer-field cases in
  `src/lib/booking-lists.unit.test.ts`, and the Payout column case in
  `src/app/dashboard/bookings/page.unit.test.ts`. pgTAP: `supabase/tests/booking_transfer.test.sql`
  and `supabase/tests/booking_transfer_concurrent.test.sql`.
- Agent: `tests/connect/stripe-connect-account.unit.test.ts` (including both same-second
  scenarios: an event in the same second as an API read, two same-second events out of order),
  `tests/stripe/client.unit.test.ts` and `tests/connect/stripe-connect-account.integration.test.ts`
  (local stack).
- Issue #200: the `payoutText` cases for a payout skipped for a refund or a dispute made in Stripe
  and for a `failed` payout (`src/lib/booking-lists.unit.test.ts`), the two event texts
  (`src/lib/booking-detail.unit.test.ts`); agent `tests/connect/retrieve-account.unit.test.ts`
  (`retrievedAt` stamped before the call), the `receive`/`fail` cases in
  `tests/connect/stripe-connect-account.unit.test.ts` (duplicate never reads Stripe, an
  unavailable account ends `failed`, a retriable error propagates without marking the event) and
  its integration test; pgTAP `supabase/tests/stripe_connect_event_receive.test.sql`.

## Manual steps (local, Stripe test mode)

1. `yarn supabase start`; root `yarn dev` (web, agent, Inngest Dev Server). A human runs it, never
   ADW.
2. Enable Connect (Express accounts) in the Stripe test dashboard.
3. Run
   `stripe listen --forward-to localhost:3011/api/stripe/webhook --forward-connect-to localhost:3011/api/stripe/connect-webhook`
   and copy its one printed `whsec_...` into both `STRIPE_WEBHOOK_SECRET` and
   `STRIPE_CONNECT_WEBHOOK_SECRET`; restart web.
4. Log in as an owner, open `/dashboard/payouts`, pick a country, "Set up payouts", fill in
   Stripe's test data (test bank account, SMS code `000-000`) and return. See "Ready to receive
   payouts" within a minute.
5. Press "Set up payouts" twice on a new tenant and check there is one account in Stripe.
6. `stripe events resend <evt_id>` for an `account.updated` and see the outcome `duplicate`.

## Known limits

- Only test mode keys are accepted; there is no production setup yet.
- A retry in a later 10-minute window while the tenant is still unlinked (the link job has not run
  yet or failed) creates a second account. The first account to report is linked; the other is
  refused by the never relink rule and stays unlinked.
- Changing the country in the same 10-minute window after a failed attempt reuses the key with
  other parameters. That is a Stripe idempotency error ("Could not finish, try again") until the
  next window.
- Refresh dedupe is per minute: a second "Refresh status" in the same UTC minute is dropped.
- Locally one Stripe CLI secret serves both endpoints; production has two endpoints and two
  secrets.
- Stripe CLI forwarding is not part of `yarn dev`.
