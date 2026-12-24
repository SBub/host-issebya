# Host billing: a Stripe subscription sets the tenant plan

**Specifications:**

- specs/issue-60-adw-2e804397-sdlc_planner-stripe-billing-tenant-plan.md
- specs/issue-85-adw-04f43181-sdlc_planner-stripe-billing-follow-ups.md
- specs/issue-83-adw-62425327-sdlc_planner-preserve-subscription-period-end.md
- specs/issue-99-adw-1956f754-sdlc_planner-keep-trialing-status-on-checkout.md

Issues #60 (M2.4), #85, #83 and #99. Design: `docs/design/multi-tenant.md` D2, D4 and D8.

## Overview

An owner upgrades a tenant to `pro` with Stripe Billing (Checkout in subscription mode) and manages
or cancels it in the Stripe Customer Portal. Only a signed Stripe webhook changes `tenant.plan`;
the return page after Checkout never does. The webhook is verified in `apps/web`, handed to the
agent through Inngest, and applied in one database transaction by `public.apply_stripe_event`,
idempotent on the Stripe event id and safe against events arriving out of order.

## Why the webhook hands off to the agent

- `apps/web/src` never uses the service role key (anon key and the user's session only), and a
  Stripe event has no user session. Billing is a cross-tenant system job, so it runs with the
  service role in the agent, like the reservation sweeper (D4).
- `POST /api/stripe/webhook` (`src/app/api/stripe/webhook/route.ts`, logic in
  `src/lib/stripe-webhook.ts`) reads the raw body, verifies the `stripe-signature` header with
  `STRIPE_WEBHOOK_SECRET`, normalizes the four handled event types
  (`checkout.session.completed`, `customer.subscription.created`, `.updated`, `.deleted`) and
  sends `BILLING_STRIPE_EVENT` (`billing/stripe-event.received`) with the Inngest id
  `stripe-<evt_id>`. A bad signature is 400, another event type is 200 `ignored`, a failed send is
  500 so Stripe retries, a missing secret is 500.
- The agent's `stripe-billing-event` function
  (`apps/guest-communication-agent/src/billing/stripe-billing-event.ts`, event schema in
  `src/billing/events.ts`) validates the data (invalid data is non-retriable), calls
  `apply_stripe_event` with the service role, logs `unknown_customer` and `stale`, and throws on a
  database error so Inngest retries.
- The route has two branches (issue #163). Subscription events still go through
  `normalizeStripeEvent` to `stripe-billing-event`, unchanged. An event that billing does not
  handle goes to `normalizeBookingPaymentEvent`: a paid booking Checkout (mode `payment`, with a
  `metadata.booking_id`) is sent as `booking/stripe-event.received` to the agent's
  `stripe-booking-event` job; anything else is still 200 `ignored` (see `guest-booking.md`,
  "The payment webhook"). Billing behaviour, its normalizer and its tests are unchanged.

## Data model

Migration `supabase/migrations/20261216113459_stripe_billing_subscription.sql`.

Migration `supabase/migrations/20261216133707_apply_stripe_event_relookup_customer.sql` (issue #85)
replaces `apply_stripe_event` with the same signature and body plus one re-lookup (see below).

Migration `supabase/migrations/20261216144726_apply_stripe_event_keep_period_on_checkout.sql`
(issue #83) replaces `apply_stripe_event` with the same signature and body except the checkout
rule (see below).

Migration `supabase/migrations/20261216174500_apply_stripe_event_keep_status_on_checkout.sql`
(issue #99) replaces `apply_stripe_event` with the same signature and body except that a checkout
keeps a stored `trialing` status (see below).

- `tenant.stripe_customer_id`: the tenant's Stripe customer, UNIQUE, written only by the service
  role (linked by `apply_stripe_event` from a signed event).
- `tenant_subscription`: `tenant_id` primary key, `stripe_subscription_id` UNIQUE, `status`,
  `current_period_end`, `cancel_at_period_end`, `stripe_event_created`, `updated_at`. RLS: members
  read their own tenant's row; only the service role writes. Immutable `tenant_id` trigger.
- `stripe_event`: `event_id` primary key (the D2 UNIQUE), `type`, `stripe_object_id`,
  `received_at`, `processed_at`, `outcome` (`applied`, `stale`, `unknown_customer`, `ignored`,
  `unknown_account`). Service role only (RLS on, no grants to `anon` or `authenticated`). It also
  records the Connect `account.updated` events applied by `apply_stripe_account_state` (issue
  #161); `unknown_account` comes only from those. See `apps/web/app_docs/host-payouts-connect.md`.

## apply_stripe_event

`public.apply_stripe_event(...)`, service role only, returns one outcome:

- `duplicate`: the event id was seen before; nothing changes.
- `unknown_customer`: no tenant for the customer and the hint was not followed. The hint
  (`client_reference_id` or `metadata.tenant_id`) links a tenant only when it has no customer yet;
  a tenant already linked to another customer is never relinked. Before returning
  `unknown_customer`, the function looks the tenant up again by `stripe_customer_id`, so a customer
  linked by a concurrent call while this one waited on the tenant lock is found and the event
  applies, instead of being recorded as `unknown_customer` (which a redelivery would then only see
  as `duplicate`).
- `ignored`: no subscription yet (for example a Checkout with an unpaid asynchronous payment); the
  customer link stays.
- `stale`: the event must not apply.
- `applied`: `tenant_subscription` and `tenant.plan` are updated.

Ordering rules (from the function comment):

- An event older than the stored `stripe_event_created` is stale.
- The same subscription never leaves a terminal status (`canceled`, `incomplete_expired`).
- A different subscription replaces the stored one only when the stored status does not grant
  `pro` or the incoming one does, so the end of an old subscription never ends the current one.
- A `checkout.session.completed` for the stored subscription keeps `current_period_end` and
  `cancel_at_period_end`, because the checkout carries no period and Stripe usually sends it after
  `customer.subscription.created`. It also keeps a stored `trialing` status, because the normalizer
  always sends `active` for a paid checkout; any other stored status (for example `incomplete`)
  still becomes `active`, so a paid checkout never leaves the tenant on `free`. Every other applied
  event writes every column.

Lock order: `tenant`, then `tenant_subscription`, then (through the trigger) `tenant_quota`. The
tenant row lock serialises every event of a tenant. The first link of a customer is safe in two
ways: the re-lookup by `stripe_customer_id` before `unknown_customer` in the database, and the
Inngest concurrency key of `stripe-billing-event` (`STRIPE_BILLING_CONCURRENCY`: `limit: 1`,
`key: "event.data.customer_id"`), which runs at most one event per customer at a time. Events
without a `customer_id` share one queue; they can only end as `unknown_customer`.

## Quota follow trigger

`tenant_plan_follow_quota` (function `private.tenant_plan_follow_quota()`) runs after an update of
`tenant.plan` that changes it, whoever made the change (the billing job or `admin:set-plan`). It
moves the current month's `tenant_quota.included` and `overage_percent` to the new plan's values
and keeps `used` and `warned_at`. With no quota row for the month it creates nothing; the first
reservation creates it from the new plan.

## Status to plan

`active`, `trialing` and `past_due` give `pro`; every other status (`unpaid`, `canceled`,
`incomplete`, `incomplete_expired`, `paused`) gives `free`. The database is the source of truth;
`src/lib/billing.ts` mirrors it for the Plan page.

## Idempotency keys

- Checkout: `checkout-<tenant>-<request_id>` (`src/lib/billing-checkout.ts`). The request id is
  rendered with the Plan page, so a double submit returns the same session.
- Customer: a new Checkout first searches Stripe for a customer whose `metadata.tenant_id` is the
  tenant (`customers.search`), which reuses a customer left by an abandoned Checkout. Otherwise it
  creates one with the key `customer-<tenant>-<first 16 hex of sha256 of the params>`
  (`customerIdempotencyKey`), so a changed owner email gives a new key instead of a Stripe
  `idempotency_error`. Search is eventually consistent (a new customer may be missing for about a
  minute); the keyed create covers that window.
- Webhook: the Stripe event id, stored in `stripe_event` (a redelivered event is `duplicate`).
- Inngest: the event id `stripe-<evt_id>`, so a repeated send is deduplicated.

## Environment

In `apps/web/.env.development` (see `apps/web/.env.example`), server only, never `NEXT_PUBLIC_`:

- `STRIPE_SECRET_KEY`: a test mode key; `src/lib/stripe.ts` refuses anything but `sk_test_` or
  `rk_test_`.
- `STRIPE_PRICE_PRO`: the monthly price id of the "Pro" product.
- `STRIPE_WEBHOOK_SECRET`: the `whsec_...` printed by `stripe listen`.
- `WEB_APP_URL`: the base of the Checkout and Portal return URLs (`http://localhost:3011`).

## Plan page

- `/dashboard/plan` (`src/app/dashboard/plan/`): owner only (staff and visitors are sent away and
  see no "Plan" link). Shows the plan, the subscription, this month's Usage card, "Upgrade to Pro"
  (Stripe Checkout, on `free`) and "Manage billing" (Customer Portal, once a customer is linked).
  The tenant is derived on the server; a tenant id sent by the browser is ignored.
- `/dashboard/plan/return` (`return/page.tsx`): where Checkout returns. It says the payment is
  "processing" (`?result=success`) or that Checkout was cancelled, and never changes the plan.

## Admin script

`yarn workspace web admin:set-plan` still works and still applies the update, but prints a warning
to stderr when the tenant has a `tenant_subscription` that grants `pro`: the next webhook may
overwrite the plan. It is a support tool now; Stripe billing is the normal path.

## Tests

- pgTAP: `supabase/tests/stripe_billing.test.sql` (UNIQUEs, isolation, service role only writes,
  idempotency, ordering, status mapping, unknown customer, quota follow, and a checkout after the subscription event for the same
  subscription keeping the stored period end, and a checkout keeping a stored trialing status),
  `supabase/tests/stripe_event_concurrent.test.sql` (dblink: a second event for a customer being
  linked concurrently applies after the re-lookup),
  `supabase/tests/stripe_event_same_second.test.sql` (documents the arrival-order result of two
  events in the same `created` second) and `supabase/tests/rls_enabled.test.sql`.
- Web unit: `src/lib/stripe-webhook.unit.test.ts`, `src/app/api/stripe/webhook/route.unit.test.ts`,
  `src/lib/billing-checkout.unit.test.ts`, `src/lib/billing.unit.test.ts`,
  `src/lib/stripe.unit.test.ts`, `src/app/dashboard/plan/actions.unit.test.ts`,
  `src/lib/routes.unit.test.ts`, `src/lib/permissions.unit.test.ts` and
  `scripts/admin-set-plan.unit.test.ts`.
- Web integration (local stack): `tests/integration/billing.integration.test.ts`.
- Agent: `tests/billing/stripe-billing-event.unit.test.ts` and
  `tests/billing/stripe-billing-event.integration.test.ts` (local stack).

## Manual steps (local, Stripe test mode)

1. `yarn supabase start`; root `yarn dev` (web, agent, Inngest Dev Server).
2. In Stripe test mode: create a product "Pro" with a monthly price, put its id in
   `STRIPE_PRICE_PRO`, a test secret key in `STRIPE_SECRET_KEY`, and enable the Customer Portal.
3. Run
   `stripe listen --forward-to localhost:3011/api/stripe/webhook --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted`,
   copy the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET`, restart web.
4. Log in as an owner, open `/dashboard/plan`, "Upgrade to Pro", pay with card
   4242 4242 4242 4242 (any future date, any CVC), see the "processing" page, then `Pro` on
   `/dashboard/plan`.
5. "Manage billing", cancel immediately in the Portal (or `stripe subscriptions cancel <sub>`), see
   `Free` and the guest chat unavailable.
6. `stripe events resend <evt_id>` and see the plan unchanged (`duplicate`).

## Known limits

- Only test mode keys (`sk_test_`, `rk_test_`) are accepted; there is no production setup yet.
- A failed Inngest run is replayed in Inngest, or the event is sent again with
  `stripe events resend <evt_id>`.
- Top-up and plans beyond `pro` are still open.
- Two events of one subscription with the same `created` second apply in arrival order (the stale
  check compares seconds only); correct ordering is tracked separately.
