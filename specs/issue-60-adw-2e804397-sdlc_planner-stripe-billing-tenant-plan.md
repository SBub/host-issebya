# Feature: M2.4 Host billing: Stripe Billing subscription sets tenant.plan

## Metadata

issue_number: `60`
adw_id: `2e804397`
issue_json: `{"number":60,"title":"M2.4 Host billing: Stripe Billing subscription sets tenant.plan","body":"Blocked by #59 ... (see GitHub issue #60 for the full body: data, checkout, webhook, admin script, local development and safety, acceptance)"}`

## Feature Description

Hosts pay for the AI chat plan themselves. An owner opens a new "Plan" page in the dashboard, sees
the current plan, the month's included replies and usage (the M2.3 Usage card), and clicks
"Upgrade to Pro". That starts a Stripe Checkout Session in `subscription` mode for the `pro` price.
"Manage billing" opens the Stripe Customer Portal (cancel, change card). The return pages after
Checkout only say "processing": they never change the plan.

The only writer of `tenant.plan` in normal operation is the Stripe webhook. Each verified event is
applied in one database transaction that is idempotent (UNIQUE `stripe_event.event_id`) and
order-safe (an event older than the last applied one for the tenant is recorded but ignored). The
plan follows the subscription status: `active`, `trialing` and `past_due` give `pro`; every other
status gives `free`. When the plan changes, the current month's `tenant_quota` row takes the new
plan's `included` and `overage_percent` and keeps `used`. A downgrade to `free` switches the AI chat
off through the checks that already exist (`plan <> 'free'`).

This is the platform charging hosts (Stripe Billing). Stripe Connect and guest payments are M4 and
out of scope.

## User Story

As a host who owns a tenant
I want to upgrade my tenant to the Pro plan and manage my subscription myself
So that my guests get AI replies without anyone running an admin script for me, and my plan always
matches what I pay for

## Problem Statement

Today `tenant.plan` changes only through the local-only `admin:set-plan` script
(`apps/web/scripts/admin-set-plan.ts`). There is no way for a host to pay, nothing ties the plan to
a payment, and nothing protects the plan against Stripe's delivery semantics: Stripe redelivers
webhooks and does not guarantee their order, so a naive handler could apply one event twice or let
an older `customer.subscription.updated` (status `active`) undo a newer
`customer.subscription.deleted`.

There is also a hard project constraint the issue does not spell out: `apps/web/src` must never use
the service role key (`.adw/project.md` Protected, `apps/web/AGENTS.md`), while
`docs/design/multi-tenant.md` D4 assigns billing to the service role ("System jobs (billing,
sweeper, iCal sync): service role, few and reviewed"). The webhook endpoint lives in `apps/web`, but
the write it triggers needs a privilege `apps/web` may not hold.

## Solution Statement

Split the webhook into "verify and hand off" in `apps/web` and "apply" in the system job that
already holds the service role (`apps/guest-communication-agent`, which already runs every
cross-tenant job such as `reservation-sweeper`):

1. **Database (new migration).** `tenant.stripe_customer_id` (nullable, UNIQUE),
   `tenant_subscription` (members read their own row, only the service role writes), `stripe_event`
   (service role only), a trigger that keeps the current month's `tenant_quota` in step with
   `tenant.plan` (so the webhook and `admin:set-plan` behave the same), and one function
   `public.apply_stripe_event(...)`, executable by `service_role` only, that does the whole
   transaction from the issue: insert `stripe_event` with `on conflict do nothing` (duplicate: return
   `duplicate`), resolve the tenant, apply the subscription only when the event is not older than
   `stripe_event_created`, set `tenant.plan`, mark `processed_at`.
2. **Webhook `POST /api/stripe/webhook` (apps/web route handler).** Reads the raw body, verifies the
   `Stripe-Signature` header with `stripe.webhooks.constructEvent` and `STRIPE_WEBHOOK_SECRET`
   (400 otherwise), normalizes the four handled event types into a small typed record (no raw
   payload, no card data), and sends one Inngest event `billing/stripe-event.received` with id
   `stripe-<evt_id>` (the same pattern as `src/lib/agent-events.ts`). Returns 200 after the send;
   500 when the secret is unset or the send fails, so Stripe retries. Unhandled event types get 200
   without a send. No service role, no database write in `apps/web`.
3. **Billing job (apps/guest-communication-agent).** A new Inngest function `stripe-billing-event`
   validates the event data (zod) and calls `apply_stripe_event` with `createAdminClient()` in one
   `step.run`. It logs `unknown_customer` (ids only) and returns the outcome. Inngest retries on a
   database error; the `stripe_event` primary key makes a retry or a redelivery a no-op.
4. **Checkout and Portal (apps/web).** Owner-only `/dashboard/plan` page with server actions. The
   tenant is derived server-side from the caller's owner membership (one owned tenant per login),
   never sent by the browser. The page renders a fresh `request_id` (hidden input); the action
   passes the idempotency key `checkout-<tenant_id>-<request_id>` to Stripe, so a double click
   returns the same session. The Stripe customer is reused from `tenant.stripe_customer_id` when
   set, otherwise created with idempotency key `customer-<tenant_id>` and metadata `tenant_id`; the
   webhook links it to the tenant (`checkout.session.completed` with `client_reference_id`).
5. **Admin script.** `admin:set-plan` still works, and prints a warning when the tenant has a
   subscription whose status grants `pro` (the next webhook would overwrite the change).

Ordering rule implemented in `apply_stripe_event` (Stripe's `created` has one-second resolution):

- An event older than the stored `stripe_event_created` is ignored (`stale`).
- An event with the same `created` is applied, except that a subscription id whose stored status is
  terminal (`canceled`, `incomplete_expired`) never leaves it: Stripe never reactivates such a
  subscription, so this is what keeps a late `updated` (active) from undoing `deleted`.
- An event for a different subscription id than the stored one replaces the row only when the
  stored status does not grant `pro` or the incoming status does: the end of an old subscription
  never ends the current one.

## Relevant Files

Use these files to implement the feature:

- `README.md`: repository overview; the Layout and Run locally sections mention Stripe CLI
  forwarding as a future `SERVICES` entry.
- `AGENTS.md`: repo rules (yarn only, conventional commits, four-file doc convention, keep
  `.adw/project.md` in step).
- `.adw/project.md`: profile (Protected: no service role in `apps/web/src`, never touch a hosted
  Supabase project, never edit an applied migration, no em-dashes; Tests: validation commands).
- `docs/conditional-docs.md`: documentation index; add the new feature doc entry.
- `docs/design/multi-tenant.md`: D2 UNIQUE table (`stripe_event.event_id`), D4 access model
  (billing is a service role system job), D8 plan limits, build plan M2. Update the `stripe_event`
  row and the M2 build plan line to what is built.
- `supabase/app_docs/tenant-core-schema.md`: tenant billing columns are service role only; RLS and
  isolation test conventions; `supabase/tests/00000-test-helpers.sql` helpers.
- `supabase/app_docs/plan-limits-cost-tracking.md`: `plan`, `tenant_quota` (frozen `included` and
  `overage_percent`, "M2.4 must update both on the current month together"), `admin:usage`.
  Update its Known limits and the `tenant_quota` writers.
- `supabase/app_docs/guest-conversation-agent-rls.md`: chat availability (`plan <> 'free'`,
  `unit_chat_available`, `conversation_insert_guest`) which the downgrade relies on unchanged.
- `apps/web/app_docs/login.md`: `admin:set-plan` behaviour; update the section on it.
- `apps/web/app_docs/integration-test-fixture.md`: how integration tests create and delete their
  own tenant.
- `apps/guest-communication-agent/app_docs/tenant-agent-guest-reply.md`: the agent's Inngest
  functions and the `reservation-sweeper` pattern the new function follows.
- `supabase/migrations/20261210140106_tenant_core_schema.sql`: `tenant` table
  (`stripe_account_id` UNIQUE pattern).
- `supabase/migrations/20261210174336_tenant_core_invariants.sql`: `tenant` update grants
  (`authenticated` may update only `name`), `private.prevent_tenant_id_change`.
- `supabase/migrations/20261210140108_tenant_core_rls.sql`: `private.member_tenant_ids()` and the
  member select policy pattern.
- `supabase/migrations/20261216080914_plan_limits_cost_tracking.sql` and
  `supabase/migrations/20261216103148_reservation_sweeper_rerun_overage.sql`: `plan`,
  `tenant_quota`, `private.current_period_start()`, `reserve_reply` lock order (event then quota,
  never the tenant row), service-role-only function pattern (`quota_drift`).
- `supabase/tests/00000-test-helpers.sql`, `supabase/tests/plan_limits.test.sql`,
  `supabase/tests/host_b_isolation.test.sql`, `supabase/tests/rls_enabled.test.sql`: pgTAP patterns;
  `rls_enabled` lists every public table and must list the two new ones.
- `apps/web/AGENTS.md`: web rules (server actions only, never `tenant_id` from the browser, env at
  call time, `failOnDbError`, `@/` imports, integration test rules).
- `apps/web/package.json`: add the `stripe` dependency.
- `apps/web/.env.example`: document `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
  `STRIPE_PRICE_PRO`, `WEB_APP_URL` with placeholders.
- `apps/web/src/lib/agent-events.ts`: the Inngest send pattern (client built at call time,
  injectable `send`, LANDMINE comment pairing with the agent).
- `apps/web/src/lib/env.ts`: `supabaseEnv()` pattern for env read at call time.
- `apps/web/src/lib/routes.ts` and `apps/web/src/lib/routes.unit.test.ts`: every dashboard path
  lives here.
- `apps/web/src/lib/permissions.ts`: role helpers; add `canManageBilling`.
- `apps/web/src/lib/host-content.ts` (`loadMemberships`), `apps/web/src/lib/profiles.ts`
  (`loadMemberTenants`): loaders the Plan page reuses.
- `apps/web/src/app/dashboard/layout.tsx`: dashboard navigation; add the "Plan" link for owners.
- `apps/web/src/app/dashboard/page.tsx` and `apps/web/src/app/dashboard/usage-card.tsx`: the Usage
  card the Plan page reuses.
- `apps/web/src/lib/supabase/db-failure.ts`: `failOnDbError` for every Supabase error.
- `apps/web/src/lib/uuid.ts`: `isUuid` for the request id.
- `apps/web/src/proxy.ts`: confirm `/api/stripe/webhook` is not a protected path (it is not under
  `/dashboard`, `/host` or `/chats`) and that the proxy does not consume the request body.
- `apps/web/scripts/admin-set-plan.ts`, `apps/web/scripts/admin-set-plan-args.ts`,
  `apps/web/scripts/admin-set-plan.unit.test.ts`: add the active subscription warning.
- `apps/web/scripts/admin-usage-report.ts`: `PLAN_PRICE_USD` comment says Stripe comes with M2.4;
  leave the constant, update the comment.
- `apps/web/tests/integration/fixture-tenant.ts`: test-only service role client and fixture tenant.
- `apps/guest-communication-agent/AGENTS.md`: agent conventions (comments only for landmines,
  integration test skip rules).
- `apps/guest-communication-agent/src/tenant-agent/reservation-sweeper.ts`: the model for a small
  service-role Inngest function with an injectable dependency.
- `apps/guest-communication-agent/src/tenant-agent/events.ts`: event schema pattern (zod,
  `z.guid()`), LANDMINE pairing.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts`: register the new function.
- `apps/guest-communication-agent/src/lib/supabase.ts`: `createAdminClient()`.
- `apps/guest-communication-agent/src/lib/inngest.ts`: the agent's Inngest client.
- `apps/guest-communication-agent/tests/tenant-agent/reservation-sweeper.integration.test.ts`,
  `apps/guest-communication-agent/tests/tenant-agent/fixture-tenant.ts`,
  `apps/guest-communication-agent/tests/outbox/local-service-stack.ts`: integration test pattern
  with the service role and an own fixture tenant.
- `packages/dev-stack/src/services.ts`: the place a `stripe listen` service would go (not added in
  this issue, see Notes).

### New Files

- `supabase/migrations/<timestamp>_stripe_billing_subscription.sql`: created with
  `yarn supabase migration new stripe_billing_subscription`.
- `supabase/tests/stripe_billing.test.sql`: pgTAP for UNIQUEs, RLS, isolation, grants and
  `apply_stripe_event` (idempotency, ordering, plan mapping, quota follow).
- `apps/web/src/lib/stripe.ts`: `stripeEnv()` and `stripeClient()` (env at call time, test keys
  only).
- `apps/web/src/lib/stripe-webhook.ts`: `normalizeStripeEvent(event)` (pure) and
  `handleStripeWebhook({ body, signature, secret, send })` (verify, normalize, send).
- `apps/web/src/lib/stripe-webhook.unit.test.ts`: signature and normalization tests.
- `apps/web/src/lib/billing-events.ts`: `BILLING_STRIPE_EVENT` name, `stripeEventId()`, type of the
  event data, default Inngest `send` (LANDMINE pair with the agent).
- `apps/web/src/lib/billing-checkout.ts`: `startCheckoutSession(...)` and `openPortalSession(...)`
  with an injected Stripe client (pure orchestration, testable).
- `apps/web/src/lib/billing-checkout.unit.test.ts`: idempotency key, customer reuse, session
  parameters.
- `apps/web/src/lib/billing.ts` and `apps/web/src/lib/billing.unit.test.ts`: `planForStatus(status)`
  and `subscriptionLabel(row)` shared by the Plan page and the admin script warning.
- `apps/web/src/app/api/stripe/webhook/route.ts`: the route handler (`runtime = "nodejs"`,
  `dynamic = "force-dynamic"`).
- `apps/web/src/app/api/stripe/webhook/route.unit.test.ts`: route-level tests with signed payloads.
- `apps/web/src/app/dashboard/plan/page.tsx`: the Plan page (owner only).
- `apps/web/src/app/dashboard/plan/actions.ts`: `upgradeToPro(formData)` and `manageBilling()`
  server actions.
- `apps/web/src/app/dashboard/plan/actions.unit.test.ts`: owner check, tenant derived server-side,
  request id validation, redirect to the session URL.
- `apps/web/src/app/dashboard/plan/return/page.tsx`: the success and cancel return page
  ("processing", no write).
- `apps/web/tests/integration/billing.integration.test.ts`: against the local stack with an own
  fixture tenant: a member reads their tenant's `tenant_subscription`, a member of another tenant
  reads nothing, `authenticated` cannot write `tenant_subscription`, `stripe_event` or
  `tenant.plan` / `tenant.stripe_customer_id`.
- `apps/guest-communication-agent/src/billing/events.ts`: event name, id rule and zod schema
  (LANDMINE pair with `apps/web/src/lib/billing-events.ts`).
- `apps/guest-communication-agent/src/billing/stripe-billing-event.ts`: `applyBillingEvent(...)`
  and the Inngest function `stripe-billing-event`.
- `apps/guest-communication-agent/tests/billing/stripe-billing-event.unit.test.ts`: schema
  rejection, outcome logging, RPC argument mapping.
- `apps/guest-communication-agent/tests/billing/stripe-billing-event.integration.test.ts`: the
  webhook acceptance scenarios against the local stack, with an own fixture tenant.
- `apps/web/app_docs/host-billing.md`: feature doc (design, data, flows, env, manual steps with
  `stripe listen` and card 4242 4242 4242 4242, tests).

## Implementation Plan

### Phase 1: Foundation

The database: the migration with the column, the two tables, RLS, grants, the quota-follow trigger
and `apply_stripe_event`, plus its pgTAP tests. Everything else depends on the function signature
and its outcomes (`applied`, `stale`, `duplicate`, `unknown_customer`, `ignored`).

### Phase 2: Core Implementation

`apps/web`: Stripe client factory, webhook verification and normalization, the Inngest hand-off,
the route handler, the checkout and portal orchestration and the Plan page with its server actions.
`apps/guest-communication-agent`: the event schema and the `stripe-billing-event` Inngest function
that calls `apply_stripe_event` with the service role.

### Phase 3: Integration

Register the function in the agent's Inngest route, add the "Plan" link to the dashboard
navigation, the admin script warning, env documentation, the feature doc, the docs index, the
design doc update and the integration tests against the local stack.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before coding

- Read `apps/web/AGENTS.md`, `apps/guest-communication-agent/AGENTS.md`,
  `supabase/app_docs/tenant-core-schema.md`, `supabase/app_docs/plan-limits-cost-tracking.md`,
  `apps/web/app_docs/integration-test-fixture.md` and the M2 and D4 sections of
  `docs/design/multi-tenant.md`.
- Use the `stripe:stripe-best-practices` skill for the Checkout, Portal and webhook calls, and check
  the installed `stripe` SDK version's API: since API version `2025-03-31.basil`,
  `current_period_end` lives on subscription items (`items.data[0].current_period_end`), not on the
  subscription. Read it from the item, falling back to the top-level field when present.

### 2. Migration: data model

- `yarn supabase migration new stripe_billing_subscription` (never edit an applied migration).
- Header comment naming issue #60, D2, D4, D8, in the style of the existing migrations. No
  em-dashes.
- `alter table public.tenant add column stripe_customer_id text null` and
  `constraint tenant_stripe_customer_id_key unique (stripe_customer_id)`. The existing grants
  already keep it service-role only (`authenticated` may update only `name`); add a comment saying
  so.
- `create table public.tenant_subscription`: `tenant_id uuid primary key references public.tenant
(id) on delete cascade`, `stripe_subscription_id text not null` with
  `constraint tenant_subscription_stripe_subscription_id_key unique`, `status text not null` with a
  check on Stripe's statuses (`incomplete`, `incomplete_expired`, `trialing`, `active`, `past_due`,
  `canceled`, `unpaid`, `paused`), `current_period_end timestamptz null`,
  `cancel_at_period_end boolean not null default false`, `stripe_event_created timestamptz not
null`, `updated_at timestamptz not null default now()`.
  - RLS enabled; policy `tenant_subscription_select_member` for `authenticated` using
    `tenant_id in (select private.member_tenant_ids())` (same wrapper as the other member policies).
  - `revoke all on table public.tenant_subscription from anon, authenticated; grant select on table
public.tenant_subscription to authenticated;`
  - Immutable `tenant_id` trigger `tenant_subscription_tenant_id_immutable` with
    `private.prevent_tenant_id_change()` (the `rls_enabled` catalog check requires it for every
    table with `tenant_id`).
- `create table public.stripe_event`: `event_id text primary key` (this is the D2 UNIQUE
  `stripe_event.event_id`), `type text not null`, `stripe_object_id text null` (as in the design
  table), `received_at timestamptz not null default now()`, `processed_at timestamptz null`,
  `outcome text null` (check in `applied`, `stale`, `unknown_customer`, `ignored`).
  - RLS enabled, no policy; `revoke all on table public.stripe_event from anon, authenticated`.
- Comments on both tables and the new column.

### 3. Migration: quota follows the plan

- `private.tenant_plan_follow_quota()` trigger function (security definer, `set search_path =
''`), `after update of plan on public.tenant for each row when (new.plan is distinct from
old.plan)`: `update public.tenant_quota q set included = p.included_replies, overage_percent =
p.overage_percent, updated_at = now() from public.plan p where p.name = new.plan and q.tenant_id =
new.id and q.period_start = private.current_period_start()`. `used` and `warned_at` are not
  touched. With no row for the month nothing happens (the first reservation creates it from the new
  plan).
- Lock order note in a comment: the trigger runs under the tenant row lock and then locks the
  quota row; `reserve_reply`, `release_reply` and the sweeper never lock the tenant row, so no
  cycle.
- Update the `tenant_quota` table comment: written also by this trigger on a plan change.

### 4. Migration: `public.apply_stripe_event`

- Signature: `public.apply_stripe_event(event_id text, event_type text, event_created timestamptz,
customer_id text, subscription_id text, subscription_status text, current_period_end timestamptz,
cancel_at_period_end boolean, tenant_hint uuid) returns text`. Security invoker, `set search_path
= ''`, `revoke all ... from public, anon, authenticated; grant execute ... to service_role` (the
  `quota_drift` pattern: a cross-tenant system job, D4).
- Body, in one transaction (the function call):
  1. `insert into public.stripe_event (event_id, type, stripe_object_id) values (...) on conflict
on constraint stripe_event_pkey do nothing`; when no row was inserted return `duplicate`.
  2. Resolve the tenant: the tenant whose `stripe_customer_id = customer_id`. When none, and
     `tenant_hint` names a tenant whose `stripe_customer_id` is null, link it
     (`update tenant set stripe_customer_id = customer_id`); `tenant_hint` is
     `client_reference_id` on `checkout.session.completed` and `metadata.tenant_id` on
     subscription events (set by our own Checkout call in `subscription_data.metadata`). A hint
     naming a tenant already linked to a different customer is not followed. No tenant: set
     `processed_at`, `outcome = 'unknown_customer'`, return `unknown_customer`.
  3. When `subscription_id` or `subscription_status` is null (a checkout that is not paid yet), set
     `outcome = 'ignored'`, return `ignored` (the customer link from step 2 stays).
  4. Lock the tenant's `tenant_subscription` row (`for update`). Return `stale` (and record it)
     when, per the ordering rule in the Solution Statement, the event must not apply: older than
     `stripe_event_created`; same subscription id with a terminal stored status and a non-terminal
     incoming one; or a different subscription id while the stored status grants `pro` and the
     incoming does not.
  5. Upsert `tenant_subscription` (`on conflict (tenant_id) do update`), setting every column and
     `stripe_event_created = event_created`, `updated_at = now()`.
  6. `update public.tenant set plan = case when subscription_status in ('active', 'trialing',
'past_due') then 'pro' else 'free' end where id = v_tenant and plan is distinct from <that>`
     (the trigger from task 3 moves the month's quota).
  7. `update stripe_event set processed_at = now(), outcome = 'applied'`; return `applied`.
- Comment on the function stating the ordering rule and the outcomes.

### 5. pgTAP: `supabase/tests/stripe_billing.test.sql`

Using the helpers in `supabase/tests/00000-test-helpers.sql` (two tenants A and B with owners):

- `col_is_unique` / constraint checks for `stripe_event.event_id` (primary key),
  `tenant.stripe_customer_id` and `tenant_subscription.stripe_subscription_id`; a second insert of
  the same value throws 23505 in each case.
- RLS: as a member of B, selecting `tenant_subscription` returns no row of A; as a member of A it
  returns A's row. As `authenticated`, insert, update and delete on `tenant_subscription` and any
  access to `stripe_event` throw 42501; `update tenant set plan` and `set stripe_customer_id` throw 42501. `anon` reads nothing. `apply_stripe_event` is not executable by `anon` or
  `authenticated` (42501).
- As `service_role`:
  - `checkout.session.completed` with `tenant_hint` A, status `active`: returns `applied`, links
    `stripe_customer_id`, A becomes `pro`.
  - The same `event_id` again returns `duplicate`; after setting A back to `free` by hand the
    redelivery still returns `duplicate` and A stays `free` (the event is applied once).
  - `customer.subscription.deleted` (`canceled`, created t+10) sets `free`; then
    `customer.subscription.updated` (`active`, created t+5) returns `stale` and A stays `free`;
    an `updated` (`active`) with the same `created` as the stored `canceled` also returns `stale`.
  - `past_due` keeps `pro`; `unpaid` and `incomplete_expired` set `free`.
  - Unknown customer without a hint: `unknown_customer`, no row in `tenant_subscription`, no plan
    change, `stripe_event.processed_at` set.
  - Quota follow: with A's month row at `used = 3` on `free` (`included = 0`), the upgrade sets
    `included` and `overage_percent` to `pro`'s values and `used` stays 3; the downgrade sets them
    back and `used` stays 3.
  - An `ended` old subscription id (different from the stored active one) returns `stale` and keeps
    `pro`.
- Update `supabase/tests/rls_enabled.test.sql`: `has_table` for `tenant_subscription` and
  `stripe_event`, and bump `plan(n)`.

### 6. Apply and verify the database locally

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`. Fix until green.

### 7. apps/web: dependency and env

- `yarn workspace web add stripe`.
- `apps/web/.env.example`: a "Stripe (test mode only), server only, never `NEXT_PUBLIC_`" block with
  `STRIPE_SECRET_KEY=sk_test_replace_me`, `STRIPE_WEBHOOK_SECRET=whsec_replace_me`,
  `STRIPE_PRICE_PRO=price_replace_me`, and `WEB_APP_URL=http://localhost:3011` (the base of the
  Checkout and Portal return URLs). Explain that `stripe listen` prints the local webhook secret.
- `apps/web/src/lib/stripe.ts`: `stripeEnv()` reads the four variables at call time and throws a
  clear error for a missing one; `stripeClient()` builds `new Stripe(secretKey)` and refuses a key
  that does not start with `sk_test_` or `rk_test_` (test mode only, issue section 5). The
  webhook secret is read separately so the webhook does not require the checkout variables.

### 8. apps/web: webhook verification and hand-off

- `apps/web/src/lib/billing-events.ts`: `BILLING_STRIPE_EVENT = "billing/stripe-event.received"`,
  `stripeEventId(eventId) = \`stripe-${eventId}\``, the `BillingStripeEventData` type
(`event_id`, `type`, `created`(ISO),`customer_id`, `subscription_id`, `status`,
`current_period_end`, `cancel_at_period_end`, `tenant_hint`, `object_id`) and a default `send`built at call time as in`agent-events.ts`. LANDMINE comment: the agent's
`src/billing/events.ts` receives this name and data; change both together.
- `apps/web/src/lib/stripe-webhook.ts`:
  - `normalizeStripeEvent(event: Stripe.Event): BillingStripeEventData | null` for
    `checkout.session.completed` (only `mode === "subscription"`; status `active` when
    `payment_status` is `paid` or `no_payment_required`, else null status so the database only links
    the customer; `tenant_hint = client_reference_id` when it is a uuid) and
    `customer.subscription.created|updated|deleted` (status from the subscription,
    `current_period_end` from the first item, `tenant_hint = metadata.tenant_id` when a uuid).
    Any other type returns null. `created` is `new Date(event.created * 1000).toISOString()`.
  - `handleStripeWebhook({ body, signature, secret, send })` returning `{ status, body }`: no
    secret 500 (logged); no signature or `constructEvent` throws 400 `invalid signature`; null from
    `normalizeStripeEvent` 200 `ignored`; else `send({ id: stripeEventId(evt.id), name, data })`,
    200 on success, 500 on a send error (logged with the event id only, so Stripe retries).
- `apps/web/src/app/api/stripe/webhook/route.ts`: `export const runtime = "nodejs"`,
  `export const dynamic = "force-dynamic"`; `POST(request)` reads `await request.text()` (raw body,
  never `json()`), the `stripe-signature` header and `process.env.STRIPE_WEBHOOK_SECRET` at call
  time, calls `handleStripeWebhook` and returns `Response.json(body, { status })`.
- Confirm `src/proxy.ts` leaves `/api/stripe/webhook` alone (no redirect, body not read); adjust
  its matcher only if it would interfere.

### 9. apps/web: webhook tests

- `apps/web/src/lib/stripe-webhook.unit.test.ts` and
  `apps/web/src/app/api/stripe/webhook/route.unit.test.ts`. Build payloads as JSON strings, sign
  them with `stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_test_fake" })`, never
  call Stripe, inject a fake `send` (for the route: `vi.mock("@/lib/billing-events", ...)` with the
  `@/` specifier).
  - Bad signature (signed with another secret, tampered body, missing header): 400 and `send` not
    called.
  - Missing `STRIPE_WEBHOOK_SECRET`: 500, `send` not called.
  - `checkout.session.completed` (paid, subscription mode): `send` called once with id
    `stripe-<evt_id>`, `tenant_hint` = `client_reference_id`, status `active`.
  - `customer.subscription.deleted`: status `canceled`, `current_period_end` from the item.
  - Same event posted twice: both sends carry the same Inngest id (Inngest and then
    `stripe_event` dedupe).
  - Unhandled type (`invoice.paid`): 200, no send. A `send` that throws: 500.

### 10. apps/web: checkout and portal

- `apps/web/src/lib/billing.ts`: `PRO_STATUSES = ["active", "trialing", "past_due"]`,
  `planForStatus(status)` and `grantsPro(status)`, mirroring `apply_stripe_event` (comment points
  at the SQL as the source of truth). Unit tests in `billing.unit.test.ts`.
- `apps/web/src/lib/billing-checkout.ts` with an injected minimal Stripe interface (only
  `customers.create`, `checkout.sessions.create`, `billingPortal.sessions.create`):
  - `startCheckoutSession({ stripe, tenantId, customerId, ownerEmail, requestId, priceId, baseUrl })`:
    reuses `customerId` when set, else `customers.create({ email, metadata: { tenant_id } },
{ idempotencyKey: \`customer-${tenantId}\` })`; then `checkout.sessions.create({ mode:
    "subscription", customer, line_items: [{ price: priceId, quantity: 1 }], client_reference_id:
    tenantId, metadata: { tenant_id }, subscription_data: { metadata: { tenant_id } }, success_url:
    \`${baseUrl}/dashboard/plan/return?result=success\`, cancel_url: ...result=cancelled },
    { idempotencyKey: \`checkout-${tenantId}-${requestId}\` })`; returns the session URL.
  - `openPortalSession({ stripe, customerId, baseUrl })`: `billingPortal.sessions.create({
customer, return_url: \`${baseUrl}/dashboard/plan\` })`.
- `apps/web/src/lib/billing-checkout.unit.test.ts`: a fake Stripe that returns the same session for
  a repeated idempotency key and records calls. Double submit with the same request id: both calls
  pass `checkout-<tenant>-<request>`, one session exists. A different request id gives a different
  key. A stored customer id is reused (no `customers.create`). Session parameters (mode, price,
  `client_reference_id`, metadata, `subscription_data.metadata`, return URLs) are asserted.
- Routes in `apps/web/src/lib/routes.ts`: `planPath = "/dashboard/plan"` and
  `planReturnPath(result: "success" | "cancelled")`; extend `routes.unit.test.ts`.
- `apps/web/src/lib/permissions.ts`: `canManageBilling(role) = role === "owner"`; extend
  `permissions.unit.test.ts`.

### 11. apps/web: Plan page and server actions

- `apps/web/src/app/dashboard/plan/actions.ts` (`"use server"`):
  - Shared `loadOwnedTenant(supabase)`: user from `auth.getUser()` (none: redirect to login),
    memberships via `loadMemberships`, the single membership with role `owner` (none: `notFound()`
    or redirect to `/dashboard`), then `from("tenant").select("id, plan, stripe_customer_id")
.eq("id", ownedTenantId).maybeSingle()` under RLS, errors through `failOnDbError`.
  - `upgradeToPro(formData)`: `request_id` must pass `isUuid` (else a form error); the tenant comes
    from `loadOwnedTenant`, never from the form; already `pro`: redirect to `planPath`; otherwise
    `startCheckoutSession(...)` with `stripeClient()` and `stripeEnv()`, then `redirect(url)`.
    A Stripe error is logged (tenant id and error type only) and returned as a form message.
  - `manageBilling()`: requires `stripe_customer_id`; `openPortalSession` then `redirect(url)`.
- `apps/web/src/app/dashboard/plan/page.tsx` (server component): owner only (staff and non-members
  get the same handling as the action); shows "Plan: Free|Pro", the subscription status and
  `current_period_end` / "cancels at period end" from `tenant_subscription` (read under RLS), the
  `UsageCard`, an "Upgrade to Pro" form (hidden `request_id` = `crypto.randomUUID()` rendered per
  page load; the submit button disabled while pending via `useFormStatus` in a tiny client
  component or plain form) when the plan is `free`, and a "Manage billing" form when
  `stripe_customer_id` is set.
- `apps/web/src/app/dashboard/plan/return/page.tsx`: reads `result` (`success` or `cancelled`,
  anything else treated as `cancelled`), shows "Your payment is processing. Your plan updates in a
  moment." or "Checkout was cancelled. Nothing changed.", and a link back to `planPath`. No
  database write, no Stripe call.
- `apps/web/src/app/dashboard/layout.tsx`: add a "Plan" link (`planPath`) for owners only
  (`canManageBilling` on the caller's memberships).
- `apps/web/src/app/dashboard/plan/actions.unit.test.ts` (pattern of
  `src/app/dashboard/inbox/actions.unit.test.ts` with `src/testing/fake-supabase.ts`): staff gets no
  checkout and Stripe is never called; a form `tenant_id` field is ignored (the owned tenant is
  used); a bad `request_id` is refused; the owner path calls `startCheckoutSession` with the
  derived tenant and redirects to the returned URL; `manageBilling` without a customer is refused.

### 12. apps/guest-communication-agent: billing job

- `apps/guest-communication-agent/src/billing/events.ts`: `BILLING_STRIPE_EVENT`, and
  `billingStripeEventDataSchema` (zod: `event_id` string starting with `evt_`, `type` enum of the
  four types, `created` ISO datetime, nullable strings, `tenant_hint` `z.guid().nullable()`).
  LANDMINE comment pairing it with `apps/web/src/lib/billing-events.ts`.
- `apps/guest-communication-agent/src/billing/stripe-billing-event.ts`:
  - `applyBillingEvent({ data, apply, log })`: parses with the schema (invalid data throws a
    `NonRetriableError`), calls `apply(args)` mapping to `apply_stripe_event`'s named parameters,
    logs `unknown_customer` and `stale` with `event_id`, `type` and `customer_id` only, returns the
    outcome.
  - `applyStripeEventRpc(args)`: `createAdminClient().rpc("apply_stripe_event", args)`; throws on
    error (Inngest retries; the primary key makes a retry safe).
  - `stripeBillingEventFunction = inngest.createFunction({ id: "stripe-billing-event", triggers:
[{ event: BILLING_STRIPE_EVENT }] }, ({ event, step }) => applyBillingEvent({ data: event.data,
apply: (args) => step.run("apply-stripe-event", () => applyStripeEventRpc(args)), log }))`.
    A one-line comment: service role because billing is a D4 cross-tenant system job, as
    `reservation-sweeper.ts`.
- Register `stripeBillingEventFunction` in `src/app/api/inngest/route.ts`.
- `apps/guest-communication-agent/tests/billing/stripe-billing-event.unit.test.ts`: invalid data is
  rejected without calling `apply`; the argument mapping; `unknown_customer` is logged and returned
  without throwing.

### 13. Integration tests against the local stack

- `apps/guest-communication-agent/tests/billing/stripe-billing-event.integration.test.ts`
  (pattern of `reservation-sweeper.integration.test.ts`: `localServiceStack()`, skip through the
  same rules, `REQUIRE_LOCAL_STACK=1` fails instead): creates its own fixture tenant with
  `createFixtureTenant` and deletes it in `afterAll` with `deleteFixture`, asserting no leftovers;
  unique `evt_`, `cus_` and `sub_` ids per run (random suffix); also deletes its `stripe_event`
  rows. Calls `applyBillingEvent` with the real `applyStripeEventRpc`:
  - checkout completed sets `pro`; the same event twice returns `duplicate` and the plan changed
    once (set back to `free` by the service role in between, still `free` after the redelivery);
  - a newer `deleted` then an older `updated` (`active`) leaves `free`;
  - `deleted` sets `free`; unknown customer returns `unknown_customer` with no change;
  - the month's `tenant_quota` row (inserted by the test) keeps `used` across the plan change.
- `apps/web/tests/integration/billing.integration.test.ts`: own fixture tenants A and B (via
  `fixture-tenant.ts`, deleted in `afterAll`); the service client inserts A's
  `tenant_subscription` row; signed in as A's owner the row is readable, as B's owner it is not;
  as A's owner insert/update on `tenant_subscription`, reading `stripe_event` and updating
  `tenant.plan` / `tenant.stripe_customer_id` are refused. Skips with `skipOrFail`.

### 14. Admin script warning

- `apps/web/scripts/admin-set-plan-args.ts`: `activeSubscriptionWarning(row: { status: string;
stripe_subscription_id: string } | null): string | null`, a warning when the status grants `pro`
  (import `grantsPro` from `../src/lib/billing`, as the script already imports `isUuid`):
  "warning: tenant has an active Stripe subscription <id> (<status>); the next billing webhook will
  overwrite this plan".
- `apps/web/scripts/admin-set-plan.ts`: before the update, select the tenant's
  `tenant_subscription` row with the service client; print the warning to stderr when present; the
  update still runs (support tool). Update the header comment (billing replaced it as the normal
  path).
- Extend `apps/web/scripts/admin-set-plan.unit.test.ts` for `activeSubscriptionWarning` (active,
  trialing, past_due warn; canceled and none do not).

### 15. Documentation

- `apps/web/app_docs/host-billing.md`: overview, why the webhook hands off to the agent (service
  role rule), data model, `apply_stripe_event` outcomes and ordering rule, quota follow trigger,
  status to plan mapping, idempotency keys, env variables, owner-only Plan page, return pages,
  admin script warning, tests, and manual steps:
  1. `yarn supabase start`; root `yarn dev` (web, agent, Inngest Dev Server).
  2. In Stripe test mode: create a product "Pro" with a monthly price, put its id in
     `STRIPE_PRICE_PRO`, a test secret key in `STRIPE_SECRET_KEY`, enable the Customer Portal.
  3. `stripe listen --forward-to localhost:3011/api/stripe/webhook --events
checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted`,
     copy the printed `whsec_...` into `STRIPE_WEBHOOK_SECRET`, restart web.
  4. Log in as an owner, open `/dashboard/plan`, "Upgrade to Pro", pay with 4242 4242 4242 4242
     (any future date, any CVC), see the "processing" page, then `Pro` on `/dashboard/plan`.
  5. "Manage billing", cancel immediately in the Portal (or `stripe subscriptions cancel <sub>`),
     see `Free` and the guest chat unavailable.
  6. `stripe events resend <evt_id>` and see the plan unchanged (`duplicate`).
- `docs/conditional-docs.md`: append under `## apps/web` an entry for
  `apps/web/app_docs/host-billing.md` with conditions (changing the Plan page, Checkout, Portal or
  `/api/stripe/webhook`; changing `apply_stripe_event`, `tenant_subscription`, `stripe_event` or
  who writes `tenant.plan`; running `admin:set-plan` on a subscribed tenant), and a one-line pointer
  at the end of the `## supabase` section and the `## apps/guest-communication-agent` section
  (the `stripe-billing-event` function).
- `supabase/app_docs/plan-limits-cost-tracking.md`: `tenant_quota` is also written by the plan
  follow trigger; Known limits: Stripe is built (top-up still open).
- `apps/web/app_docs/login.md`: `admin:set-plan` now warns on a subscribed tenant.
- `docs/design/multi-tenant.md`: the `stripe_event` table row (add `processed_at`, `outcome`),
  `tenant` row (`stripe_customer_id`), a `tenant_subscription` row, and the UNIQUE table entries for
  `tenant.stripe_customer_id` and `tenant_subscription.stripe_subscription_id`; note under D4 that
  the billing webhook is verified in `apps/web` and applied by the service-role job in the agent.
- `apps/web/README.md`: the new env variables and the Plan page in one or two lines.
- `.adw/project.md`: no change is needed (no new port, workspace, script or env file); confirm.

### 16. Browser surface for the review phase

- No E2E suite exists (`.adw/project.md` Tests: "E2E: none yet") and `web` is not started by ADW,
  so no spec and no `e2e/*.md` journey: the reviewer checks the Plan page from the diff, the plan
  and the test output (profile Review section). The paths a later browser review would open:
  `/dashboard/plan` as an owner (plan, Usage card, "Upgrade to Pro" or "Manage billing"),
  `/dashboard/plan` as staff (no access, no "Plan" link in the navigation) and
  `/dashboard/plan/return?result=success` ("processing" text only), at desktop width.

### 17. Run the Validation Commands

- Run every command in `Validation Commands` and fix every failure before finishing.

## Testing Strategy

### Unit Tests

- `apps/web/src/lib/stripe-webhook.unit.test.ts`: signature verification with
  `generateTestHeaderString` and a fake secret, normalization of the four handled types, ignored
  types, the Inngest event id.
- `apps/web/src/app/api/stripe/webhook/route.unit.test.ts`: the HTTP contract (400, 200, 500) with
  a mocked `send`.
- `apps/web/src/lib/billing-checkout.unit.test.ts`: idempotency keys and Checkout and Portal
  parameters against a fake Stripe.
- `apps/web/src/lib/billing.unit.test.ts`: status to plan mapping.
- `apps/web/src/app/dashboard/plan/actions.unit.test.ts`: owner-only, tenant derived server-side,
  request id validation.
- `apps/web/src/lib/routes.unit.test.ts`, `apps/web/src/lib/permissions.unit.test.ts`,
  `apps/web/scripts/admin-set-plan.unit.test.ts`: the small additions.
- `apps/guest-communication-agent/tests/billing/stripe-billing-event.unit.test.ts`: schema,
  mapping, logging.

### Test Coverage

- pgTAP `supabase/tests/stripe_billing.test.sql`: the three UNIQUEs, tenant B cannot read A's
  subscription, only the service role writes, `apply_stripe_event` idempotency (same event twice
  changes the plan once), ordering (older `updated` after newer `deleted` keeps `free`), status to
  plan mapping, unknown customer, quota follow keeping `used`. Catches every database rule of the
  issue; all of it fails today because none of these objects exist.
- pgTAP `supabase/tests/rls_enabled.test.sql` (extended): the two new tables exist with RLS and the
  `tenant_id` trigger.
- Unit (Vitest) `apps/web/src/lib/stripe-webhook.unit.test.ts` and
  `apps/web/src/app/api/stripe/webhook/route.unit.test.ts`: a bad signature is rejected and a valid
  event is handed off once with a stable id; fails without the route.
- Unit (Vitest) `apps/web/src/lib/billing-checkout.unit.test.ts`: double submit with the same
  request id passes the same idempotency key and yields one session; fails without the checkout
  code.
- Unit (Vitest) `apps/web/src/app/dashboard/plan/actions.unit.test.ts`: staff cannot start a
  checkout, a browser-sent tenant id is ignored.
- Unit (Vitest) `apps/web/scripts/admin-set-plan.unit.test.ts` (extended): the warning for an
  active subscription.
- Integration (Vitest, local stack)
  `apps/guest-communication-agent/tests/billing/stripe-billing-event.integration.test.ts`: the
  webhook acceptance scenarios end to end from the job to the database with the service role, own
  tenant created and deleted.
- Integration (Vitest, local stack) `apps/web/tests/integration/billing.integration.test.ts`: RLS
  isolation of `tenant_subscription` and the write refusals as seen through supabase-js by real
  signed-in owners.
- Unit (Vitest) `apps/guest-communication-agent/tests/billing/stripe-billing-event.unit.test.ts`:
  malformed event data never reaches the database.

### Edge Cases

- Redelivered event (same `event_id`): `duplicate`, no change, even when the plan was changed in
  between.
- Out of order: older `updated` (`active`) after newer `deleted`; same-second `updated` after
  `deleted` (terminal status is never left).
- `customer.subscription.created` arriving before `checkout.session.completed`: linked through
  `metadata.tenant_id` when the tenant has no customer yet, otherwise applied by the checkout event.
- Checkout completed with `payment_status = unpaid` (asynchronous method): customer linked, plan
  unchanged (`ignored`).
- Unknown customer and no hint: `unknown_customer`, logged, 200 at the webhook, no change.
- A hint naming a tenant already linked to another customer: not followed.
- An old subscription id ending while a newer one is active: `stale`, plan stays `pro`.
- `past_due` keeps `pro`; `unpaid`, `canceled`, `incomplete`, `incomplete_expired`, `paused` give
  `free`.
- Plan change with no `tenant_quota` row this month: no row created; with a row: `included` and
  `overage_percent` follow, `used` and `warned_at` kept.
- Double click on "Upgrade to Pro" (same `request_id`): one Checkout Session.
- Staff member or a user with no tenant opening `/dashboard/plan` or posting the action.
- Invalid or missing `request_id`; a forged `tenant_id` form field.
- Missing `STRIPE_WEBHOOK_SECRET` (500, Stripe retries) and a live-mode secret key (refused).
- Inngest send failure (500, Stripe retries; the Inngest id and `stripe_event` dedupe the retry).
- Unhandled event types (200, nothing sent).

## Acceptance Criteria

- A new migration adds `tenant.stripe_customer_id` (UNIQUE), `tenant_subscription`
  (`stripe_subscription_id` UNIQUE, member read, service role write) and `stripe_event`
  (`event_id` primary key, service role only), all with RLS enabled; no applied migration is edited.
- `apply_stripe_event` is executable only by `service_role` and applies an event at most once and
  never out of order; `active`, `trialing`, `past_due` give `pro`, anything else `free`.
- A plan change updates the current month's `tenant_quota.included` and `overage_percent` and keeps
  `used`.
- `POST /api/stripe/webhook` rejects a bad signature with 400, acknowledges valid handled and
  unhandled events with 200, and never uses the service role; the agent's `stripe-billing-event`
  function applies the event.
- `/dashboard/plan` is owner only, shows the plan, included replies and usage, "Upgrade to Pro"
  (Checkout in `subscription` mode for `STRIPE_PRICE_PRO`, `client_reference_id` and metadata
  tenant id, idempotency key `checkout-<tenant>-<request_id>`) and "Manage billing" (Portal). The
  return page only says "processing" or "cancelled".
- `admin:set-plan` warns when the tenant has a subscription that grants `pro`.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO` (and `WEB_APP_URL`) are in
  `apps/web/.env.example` with placeholders; no key is committed; only test keys are accepted.
- Automated tests never call Stripe; integration tests create and delete their own tenants.
- `apps/web/app_docs/host-billing.md` documents the manual steps with `stripe listen` and card
  4242 4242 4242 4242, and `docs/conditional-docs.md` indexes it.
- Every command in Validation Commands passes. No em-dashes in any file.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types of both changed workspaces.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint, including the `@/` import rule and the secrets plugin.
- `yarn prettier --check .` - formatting of every changed file, the plan and the docs.
- `yarn knip` - no unused export or dependency (the new `stripe` dependency must be used).
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit and integration tests (integration runs because the local stack is up).
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps build without Stripe env (env read at call time).
- `yarn supabase start` - local stack for the database tests (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, including `stripe_billing.test.sql` and the extended `rls_enabled.test.sql`.
- `grep -rn "$(printf '\342\200\224')" specs/issue-60-adw-2e804397-sdlc_planner-stripe-billing-tenant-plan.md apps/web apps/guest-communication-agent/src supabase docs --include=*.md --include=*.ts --include=*.tsx --include=*.sql` - must print nothing (no em-dashes).
- `grep -rn "SERVICE_ROLE\|service_role\|serviceRole" apps/web/src` - must print nothing (the web app never uses the service role).

## Notes

- New dependency: `stripe` in `apps/web` (`yarn workspace web add stripe`). Its
  `webhooks.generateTestHeaderString` builds the signed test payloads. No new dependency in the
  agent (zod and Inngest already exist there).
- Deliberate deviation from the issue's wording: the issue allows the service role in the webhook
  transaction, but `.adw/project.md` Protected and `apps/web/AGENTS.md` forbid the service role key
  in `apps/web/src`, and the profile forbids weakening a rule. The webhook therefore verifies in
  `apps/web` and hands off through Inngest to the agent, which already holds the service role for
  D4 system jobs. The transaction is still one security-checked database function, as the issue
  asks. The trade-off: the webhook acknowledges Stripe once the event is queued, so a job that fails
  all Inngest retries is not retried by Stripe; it shows as a failed run in Inngest and can be
  replayed there or with `stripe events resend <evt_id>` (the `stripe_event` primary key makes that
  safe because a failed transaction leaves no row).
- Alternatives considered and rejected: verifying the Stripe signature inside Postgres (needs the
  webhook secret stored in the database, plus provisioning per environment), and a privileged token
  minted by `apps/web` (equivalent to giving web the service role).
- The `tenant_quota` follow is a trigger on `tenant.plan`, so `admin:set-plan` and the webhook behave
  the same, as `plan-limits-cost-tracking.md` requires ("update both on the current month
  together").
- Customers created by an abandoned Checkout after the 24 hour Stripe idempotency window may be
  orphaned in Stripe (a second `customers.create`); harmless in test mode. Linking happens only
  through signed webhook events, so the webhook stays the only writer of billing columns.
- Production setup (Vercel and Inngest env, a Stripe webhook endpoint, live keys) is out of scope:
  only test keys are accepted until a later issue lifts the `sk_test_` guard.
- A `stripe listen` entry in `packages/dev-stack/src/services.ts` would make local billing one
  command; left out because it needs the Stripe CLI installed and logged in on every machine. A
  follow-up can add it as an optional service.
- Top-up purchases and plan prices beyond `pro` are not part of this issue.
