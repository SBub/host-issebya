# Feature: Stripe Connect onboarding for hosts (test mode)

## Metadata

issue_number: `161`
adw_id: `a0bc7aa8`
issue_json: `{"number":161,"title":"M4.2 Stripe Connect onboarding for hosts (test mode)"}` (full body in the GitHub issue #161)

## Feature Description

M4.2 of the multi-tenant build plan. A host gets paid only through a Stripe Connect account
(design doc section 8 "Payouts", D5 "separate charges and transfers"). This slice lets a tenant
owner create a Stripe **Express** connected account from a new dashboard page
`/dashboard/payouts`, finish Stripe-hosted onboarding in test mode, and come back to a page that
says in plain words whether payouts are ready. The tenant row stores the linked account
(`tenant.stripe_account_id`, already UNIQUE) and its readiness (transfers capability, payouts
enabled, details submitted, disabled reason, last sync time). Readiness is kept current in two
ways: an agent job that reads the account from the Stripe API (after onboarding, and on "Refresh
status"), and signed Stripe Connect `account.updated` webhook events verified in `apps/web` and
applied by an agent job. A new database rule `private.tenant_can_take_bookings(tenant_id)` says
whether a tenant can take paid bookings; M4.3 will use it. Guests cannot book yet.

The design follows the billing slice (`apps/web/app_docs/host-billing.md`) exactly: `apps/web`
never uses the service role (D4); it verifies the webhook and hands work to the agent through
Inngest; the agent writes with the service role through one idempotent, order-safe SQL function
(`public.apply_stripe_account_state`) that reuses `public.stripe_event` for redelivery dedupe.

## User Story

As a tenant owner
I want to connect a Stripe Express account from my dashboard and see when it is ready
So that guests' payments can later be transferred to me and my units become bookable

## Problem Statement

- `tenant.stripe_account_id` exists (UNIQUE, service role only) but nothing creates or links a
  Connect account, and nothing records whether Stripe allows transfers and payouts to it.
- Without a ready account, money taken in M4.3 to M4.5 could not be transferred in M4.6, and M4.3
  has no rule to decide whether a tenant's units are bookable.

## Solution Statement

1. **Database** (one new migration): five readiness columns on `public.tenant` (service role
   writes only; `authenticated` keeps its column privilege on `name` only), the new outcome
   `unknown_account` on `stripe_event_outcome_check`, the service-role-only function
   `public.apply_stripe_account_state(...)` (dedupe by event id, lock by account, link by hint only
   an unlinked tenant, re-lookup after the hint update as in issue #85, stale guard on
   `stripe_account_synced_at`), `private.tenant_can_take_bookings(tenant_id)` and a member-facing
   wrapper `public.tenant_bookings_ready(tenant_id)` so the payouts page shows the database's
   answer, never a TypeScript copy.
2. **apps/web**: `/dashboard/payouts` (owner only) with status, "Set up payouts" / "Continue
   setup" (server action: create the Express account with idempotency key
   `connect-account-<tenant_id>`, send `connect/account.link`, create a fresh Account Link,
   redirect), "Refresh status" (send `connect/account.refresh`), "Open Stripe dashboard" (Express
   login link created on click). `/dashboard/payouts/return` sends `connect/account.refresh` and
   says "Checking with Stripe". New route `/api/stripe/connect-webhook` verifies
   `STRIPE_CONNECT_WEBHOOK_SECRET`, normalizes `account.updated` and sends
   `connect/account.updated` with id `stripe-<evt_id>`. `stripeEnv()` is split so Connect code does
   not need `STRIPE_PRICE_PRO`.
3. **Agent**: `stripe` dependency and a test-key-guarded client `src/stripe/client.ts`; module
   `src/connect/` with event schemas, the job `stripe-connect-account` (link + refresh: retrieve
   the account, verify `metadata.tenant_id`, apply with `event_id = null`) and the job
   `stripe-connect-event` (apply a signed `account.updated`). Both registered in
   `src/app/api/inngest/route.ts`.
4. **Docs**: new `apps/web/app_docs/host-payouts-connect.md`, updates to the schema doc, the
   billing doc, D5 in the design doc, both `.env.example` files and `docs/conditional-docs.md`.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md`, `.adw/project.md` - repository rules: yarn only, Conventional Commits,
  no em-dash, never the service role in `apps/web/src`, local Supabase only.
- `docs/conditional-docs.md` - the index; matching entries: `supabase/app_docs/tenant-core-schema.md`
  (updating `stripe_account_id`), `apps/web/app_docs/host-billing.md` (`stripe_event`, the webhook
  pattern), `apps/web/app_docs/integration-test-fixture.md` (integration fixtures),
  `packages/dev-stack/app_docs/one-command-local-dev.md` (Stripe CLI forwarding, read to decide not
  to add it). A new entry is appended for the new doc.
- `docs/design/multi-tenant.md` - D2 (UNIQUE `stripe_account_id`, `stripe_event`), D4 (web never
  uses the service role), D5 (Connect type; to be extended), section 7 testing plan, section 8.
- `apps/web/app_docs/host-billing.md` - the pattern to copy and a doc to update (`stripe_event`
  now also stores `account.updated`, new outcome `unknown_account`).
- `supabase/app_docs/tenant-core-schema.md` - tenant columns and who writes them; to update.
- `supabase/migrations/20261216113459_stripe_billing_subscription.sql` - `stripe_event` table and
  `stripe_event_outcome_check` (the check is the unnamed column check; Postgres names it
  `stripe_event_outcome_check`), `apply_stripe_event` structure, grants style.
- `supabase/migrations/20261216133707_apply_stripe_event_relookup_customer.sql` - the issue #85
  re-lookup after the hint update, to copy.
- `supabase/migrations/20261210174336_tenant_core_invariants.sql` - `grant update (name)` on
  `tenant` to `authenticated` (no table-wide UPDATE): the new columns stay unwritable by owners
  with no extra grant work.
- `supabase/tests/stripe_billing.test.sql` - pgTAP style for service-role-only functions,
  `42501`, `23505`, duplicate and stale cases, fixture helpers.
- `supabase/tests/stripe_event_concurrent.test.sql` - the dblink concurrency harness (connection
  string from `DBLINK_*`, `pg_temp.wait_for_lock`, committed fixture cleanup) to copy.
- `supabase/tests/00000-test-helpers.sql` - `tests.authenticate_as`, fixture helpers.
- `apps/web/AGENTS.md` - web rules (anon key only, `failOnDbError`, `@/` imports, routes in
  `src/lib/routes.ts`, env read at call time, `*.dom.test.tsx` for DOM tests).
- `apps/web/src/lib/stripe.ts` (+ `stripe.unit.test.ts`) - `stripeEnv()` to split,
  `isTestModeKey`, `stripeClient`.
- `apps/web/src/lib/stripe-webhook.ts` (+ unit test) and
  `apps/web/src/app/api/stripe/webhook/route.ts` (+ `route.unit.test.ts`) - the webhook pattern to
  copy for the Connect route.
- `apps/web/src/lib/billing-events.ts` - Inngest send pattern (`new Inngest({ id:
"host-issebya-web" }).send`, id helper, LANDMINE comment linking to the agent schema).
- `apps/web/src/lib/billing-tenant.ts` - `loadOwnedTenant` (owner check, tenant from session); its
  login redirect is hard-coded to `planPath` and gets a `next` parameter.
- `apps/web/src/lib/billing-checkout.ts` - Stripe call helpers with injected client, idempotency
  key style.
- `apps/web/src/app/dashboard/plan/actions.ts`, `page.tsx`, `plan-forms.tsx`, `return/page.tsx`,
  `actions.unit.test.ts` - the owner-only page, server actions with `FormState`, return page and
  their tests, to mirror.
- `apps/web/src/app/dashboard/layout.tsx` - the owner-only "Plan" link; add "Payouts".
- `apps/web/src/lib/routes.ts` (+ `routes.unit.test.ts`) - add `payoutsPath` and
  `payoutsReturnPath`.
- `apps/web/src/lib/permissions.ts` (+ unit test) - `canManageBilling`; add `canManagePayouts`.
- `apps/web/src/lib/form-state.ts`, `apps/web/src/lib/supabase/db-failure.ts`,
  `apps/web/src/lib/uuid.ts` - helpers the new code uses.
- `apps/web/.env.example` - add `STRIPE_CONNECT_WEBHOOK_SECRET`.
- `apps/guest-communication-agent/AGENTS.md` - agent conventions (comments only for landmines,
  integration test rules, `probeFetch`).
- `apps/guest-communication-agent/src/billing/stripe-billing-event.ts`, `src/billing/events.ts` -
  the job and zod schema pattern (`NonRetriableError` on bad data, RPC wrapper that throws on a
  database error, outcome whitelist, concurrency constant).
- `apps/guest-communication-agent/tests/billing/stripe-billing-event.unit.test.ts` and
  `.integration.test.ts` - unit and local-stack test patterns (`localAgentStack`,
  `localServiceStack`, `createFixtureTenant`, `deleteFixture`).
- `apps/guest-communication-agent/src/app/api/inngest/route.ts` - register the new functions.
- `apps/guest-communication-agent/src/lib/inngest.ts`, `src/lib/supabase.ts` - the Inngest client
  and `createAdminClient`.
- `apps/guest-communication-agent/.env.example` - add `STRIPE_SECRET_KEY`.
- `apps/guest-communication-agent/package.json` - add `stripe`.
- `packages/dev-stack/src/services.ts` - read only: Stripe CLI forwarding is not added to
  `SERVICES` in this slice (see Notes), so `one-command-local-dev.md` is not changed.
- `knip.json` - entry globs already cover the new files (`src/**/*.test.ts`, `tests/**/*.test.ts`).

### New Files

- `supabase/migrations/<timestamp>_stripe_connect_account.sql` (created with
  `yarn supabase migration new stripe_connect_account`)
- `supabase/tests/stripe_connect.test.sql`
- `supabase/tests/stripe_connect_concurrent.test.sql`
- `supabase/app_docs/` - none new (the schema doc is updated)
- `apps/web/src/lib/connect.ts` and `apps/web/src/lib/connect.unit.test.ts` (countries, status
  words, disabled-reason words, refresh event id minute bucket)
- `apps/web/src/lib/connect-events.ts` and `apps/web/src/lib/connect-events.unit.test.ts`
- `apps/web/src/lib/connect-onboarding.ts` and `apps/web/src/lib/connect-onboarding.unit.test.ts`
  (Stripe calls with an injected client: create account, account link, login link)
- `apps/web/src/lib/stripe-connect-webhook.ts` and `apps/web/src/lib/stripe-connect-webhook.unit.test.ts`
- `apps/web/src/app/api/stripe/connect-webhook/route.ts` and `route.unit.test.ts`
- `apps/web/src/app/dashboard/payouts/page.tsx`
- `apps/web/src/app/dashboard/payouts/actions.ts` and `actions.unit.test.ts`
- `apps/web/src/app/dashboard/payouts/payouts-forms.tsx`
- `apps/web/src/app/dashboard/payouts/payouts-status.dom.test.tsx` (page states, rendered from a
  presentational `PayoutsStatus` component exported by `payouts-forms.tsx` or a sibling file)
- `apps/web/src/app/dashboard/payouts/return/page.tsx`
- `apps/web/app_docs/host-payouts-connect.md`
- `apps/guest-communication-agent/src/stripe/client.ts` and
  `apps/guest-communication-agent/tests/stripe/client.unit.test.ts`
- `apps/guest-communication-agent/src/connect/events.ts`
- `apps/guest-communication-agent/src/connect/stripe-connect-account.ts`
- `apps/guest-communication-agent/tests/connect/stripe-connect-account.unit.test.ts`
- `apps/guest-communication-agent/tests/connect/stripe-connect-account.integration.test.ts`

## Implementation Plan

### Phase 1: Foundation

The migration and its pgTAP tests: columns, outcome check, `apply_stripe_account_state`,
`tenant_can_take_bookings`, `tenant_bookings_ready`. Then the shared contracts: Inngest event
names, ids and data shapes on both sides (web `connect-events.ts`, agent `connect/events.ts`), the
split `stripeEnv()`, the agent Stripe client.

### Phase 2: Core Implementation

Agent jobs `stripe-connect-account` and `stripe-connect-event`. Web Connect webhook route.
Web onboarding helpers and server actions. The payouts page and the return page.

### Phase 3: Integration

Register the agent functions, add the owner-only "Payouts" nav link and routes, env examples,
docs (new feature doc, schema doc, billing doc, D5, conditional-docs), then the full validation.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read the context

- Read `apps/web/app_docs/host-billing.md`, `supabase/app_docs/tenant-core-schema.md`, D2, D4, D5
  and section 7 of `docs/design/multi-tenant.md`, `apps/web/AGENTS.md`,
  `apps/guest-communication-agent/AGENTS.md`, `apps/web/app_docs/integration-test-fixture.md`.
- Confirm the outcome check's real name locally after `yarn supabase start`:
  `select conname from pg_constraint where conrelid = 'public.stripe_event'::regclass;`
  (expected `stripe_event_outcome_check`).

### 2. Migration `stripe_connect_account`

- `yarn supabase migration new stripe_connect_account` (never edit an applied migration). Header
  comment in the style of `20261216113459_stripe_billing_subscription.sql`, plain hyphens only.
- `alter table public.tenant add column` the five columns:
  `stripe_account_transfers_active boolean not null default false`,
  `stripe_account_payouts_enabled boolean not null default false`,
  `stripe_account_details_submitted boolean not null default false`,
  `stripe_account_disabled_reason text null`,
  `stripe_account_synced_at timestamptz null`; a `comment on column` for each saying "written only
  by the service role (apply_stripe_account_state, issue #161)". Add no grant: `authenticated`
  only has `update (name)`, so an owner update of any new column is `42501`. Members keep reading
  them through the existing tenant select policy.
- `alter table public.stripe_event drop constraint stripe_event_outcome_check, add constraint
stripe_event_outcome_check check (outcome in ('applied', 'stale', 'unknown_customer',
'ignored', 'unknown_account'));` and refresh the table comment (it now also records
  `account.updated`).
- `create function public.apply_stripe_account_state(event_id text, as_of timestamptz, account_id
text, tenant_hint uuid, transfers_active boolean, payouts_enabled boolean, details_submitted
boolean, disabled_reason text) returns text language plpgsql volatile security invoker set
search_path = ''` with `#variable_conflict use_column`:
  1. If `event_id is not null`: `insert into public.stripe_event (event_id, type,
stripe_object_id) values (event_id, 'account.updated', account_id) on conflict on constraint
stripe_event_pkey do nothing`; `if not found then return 'duplicate'`.
  2. `select t.id into v_tenant from public.tenant t where t.stripe_account_id = account_id for
update`. If null and `tenant_hint is not null`: `update public.tenant t set
stripe_account_id = account_id where t.id = tenant_hint and t.stripe_account_id is null
returning t.id into v_tenant` (the update takes the row lock). If still null: re-run the
     lookup `... for update` (issue #85: under read committed the new statement sees a link the
     concurrent call committed while this one waited). If still null: record `unknown_account`
     (when an event id was given) and return `unknown_account`.
  3. Read `stripe_account_synced_at` of `v_tenant` (already locked). If it is not null and
     `as_of < synced_at`: record `stale`, return `stale`; nothing written.
  4. `update public.tenant set` the four readiness columns from the arguments and
     `stripe_account_synced_at = as_of`; record `applied`; return `applied`.
  5. "Record" means `update public.stripe_event set processed_at = now(), outcome = <outcome>
where event_id = ...` and only when `event_id is not null`. A raised error (null `as_of` or
     `account_id`: raise `22004` up front) rolls the whole call back, the `stripe_event` row
     included, so an Inngest retry is clean.
  - `comment on function` listing the outcomes and the rules (never relink, re-lookup, stale on
    strictly older `as_of`, equal `as_of` applies).
  - `revoke all on function ... from public, anon, authenticated; grant execute ... to
service_role;`
- `create function private.tenant_can_take_bookings(p_tenant_id uuid) returns boolean language sql
stable security invoker set search_path = ''`: `select coalesce((select t.stripe_account_id is
not null and t.stripe_account_transfers_active and t.stripe_account_payouts_enabled from
public.tenant t where t.id = p_tenant_id), false)`. `revoke all ... from public, anon,
authenticated; grant execute ... to service_role`. Comment: "M4.3 uses this to decide whether a
  unit is bookable."
- `create function public.tenant_bookings_ready(p_tenant_id uuid) returns boolean language sql
stable security definer set search_path = ''`: returns
  `private.tenant_can_take_bookings(p_tenant_id)` only when `p_tenant_id in (select
private.member_tenant_ids())`, else `null` (a non-member learns nothing). `revoke all ... from
public, anon; grant execute ... to authenticated, service_role`. The payouts page shows this as
  `bookings_ready`. (Security definer is needed because `private` is not callable by
  `authenticated`; the membership check is the guard; `search_path = ''`.)

### 3. pgTAP `supabase/tests/stripe_connect.test.sql`

Model on `stripe_billing.test.sql` (begin, `plan(n)`, fixtures via the test helpers, rollback).
Two tenants A and B with an owner each, plus a staff member of A. Cases:

- Columns exist with the right types and defaults (`has_column`, `col_default_is`).
- As the owner of A: `update tenant set <each new column> = ...` throws `42501` (five
  `throws_ok`); `select` of the new columns on A works and on B returns no row.
- `apply_stripe_account_state` and `private.tenant_can_take_bookings` are not executable by
  `anon` or `authenticated` (`42501`); `function_privs_are` or `throws_ok` as both roles.
- As `service_role`: first call with event `evt_1`, hint A, account `acct_a` returns `applied`,
  links A, writes the five columns; `stripe_event` row has `type = 'account.updated'`,
  `stripe_object_id = 'acct_a'`, `outcome = 'applied'`, `processed_at` not null.
- Same `evt_1` again: `duplicate`, columns unchanged, one `stripe_event` row.
- Older `as_of` with a new event id: `stale`, columns unchanged, `outcome = 'stale'`.
- Equal `as_of`: `applied`.
- `event_id = null` (API read): `applied`, no `stripe_event` row added.
- Never relink: A already on `acct_a`; call for `acct_other` with hint A returns
  `unknown_account`, A keeps `acct_a`, `outcome = 'unknown_account'` stored (the new value is
  accepted by the check).
- Hint ignored for a linked account: call for `acct_a` with hint B applies to A, B stays unlinked.
- Unknown with no hint: `unknown_account`.
- UNIQUE: as postgres, `update tenant set stripe_account_id = 'acct_a' where id = B` throws `23505`
  (`tenant_stripe_account_id_key`).
- `stripe_event` outcome check still refuses an unknown value (`23514`).
- `tenant_can_take_bookings` truth table: no account -> false; account with transfers false /
  payouts true -> false; transfers true / payouts false -> false; both true -> true; unknown tenant
  id -> false.
- `tenant_bookings_ready`: owner of A gets the value for A; owner of B gets `null` for A; staff of A
  gets the value for A; `anon` cannot execute.

### 4. pgTAP `supabase/tests/stripe_connect_concurrent.test.sql`

Copy the dblink harness from `stripe_event_concurrent.test.sql` (same `\getenv DBLINK_*`
defaults, `pg_temp.wait_for_lock`, committed fixture via a `setup` dblink session deleted at start
and end, local Docker only):

- Scenario A: session 1 (`dblink_send_query`) begins, calls `apply_stripe_account_state(null,
now(), 'acct_cc_<run>', <tenant>, ...)` and holds the transaction open; session 2 calls the
  same account with an event id and the same hint, waits on the tenant row lock (assert with
  `wait_for_lock`); commit session 1; session 2 returns `applied` or `stale`, never
  `unknown_account`; the tenant is linked exactly once to that account; the stored event outcome
  is not `unknown_account`.
- Scenario B: the reverse order (event first, link job second), same assertions.
- Clean up the fixture tenant and its `stripe_event` rows in the `setup` session.

### 5. Run the database checks

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`. Fix until green.

### 6. Web: split `stripeEnv()`

- In `apps/web/src/lib/stripe.ts` add `stripeKeyEnv(): { secretKey: string; appUrl: string }`
  (throws for missing `STRIPE_SECRET_KEY` or `WEB_APP_URL`, trims the trailing slash) and make
  `stripeEnv()` call it and add `pricePro`. Add `connectWebhookSecret()` is not needed: the route
  reads `process.env.STRIPE_CONNECT_WEBHOOK_SECRET` at request time like the billing route.
- Extend `stripe.unit.test.ts`: `stripeKeyEnv()` works without `STRIPE_PRICE_PRO`; `stripeEnv()`
  still requires it.

### 7. Web: Connect contracts and pure helpers

- `apps/web/src/lib/connect-events.ts` (mirror `billing-events.ts`, LANDMINE comment pointing at
  `apps/guest-communication-agent/src/connect/events.ts`):
  - `CONNECT_ACCOUNT_LINK = "connect/account.link"`, data `{ tenant_id, account_id }`, id
    `connectLinkEventId(tenantId, accountId) = connect-link-<tenant_id>-<account_id>`.
  - `CONNECT_ACCOUNT_REFRESH = "connect/account.refresh"`, data `{ tenant_id }`, id
    `connectRefreshEventId(tenantId, now: Date) = connect-refresh-<tenant_id>-<YYYYMMDDHHmm UTC>`
    (a minute bucket for dedupe, not a business date).
  - `CONNECT_ACCOUNT_UPDATED = "connect/account.updated"`, id `stripeEventId(evt)` reused from
    `billing-events.ts`, data `{ event_id, created (ISO), account_id, tenant_hint (uuid or null),
transfers_active, payouts_enabled, details_submitted, disabled_reason }`.
  - `type ConnectEvent` union and `sendConnectEvent(event)` built at call time.
- `apps/web/src/lib/connect.ts`:
  - `CONNECT_COUNTRIES = ["DE", "FR", "IT", "ES", "NL", "AT", "PT", "IE", "BE"] as const` with
    display names, `isConnectCountry(value)`.
  - `type PayoutsState = { linked: boolean; transfersActive; payoutsEnabled; detailsSubmitted;
disabledReason: string | null; bookingsReady: boolean | null }` and
    `payoutsStatusText(state)`: not linked -> "Not set up"; `bookingsReady` true -> "Ready to
    receive payouts"; else "Stripe needs more information: <reason words>".
  - `disabledReasonText(code)`: plain words for Stripe's `requirements.disabled_reason` values
    (`requirements.past_due`, `requirements.pending_verification`, `listed`, `under_review`,
    `rejected.*`, `platform_paused`, `other`, null when Stripe gave none but the account is not
    ready: "finish the setup in Stripe"); unknown codes get a generic sentence, never the raw code
    alone.
  - Message constants: `CONNECT_FAILED_TEXT = "Could not finish, try again"`,
    `CONNECT_COUNTRY_TEXT`, `REFRESH_SENT_TEXT`, `REFRESH_FAILED_TEXT`, `NO_ACCOUNT_TEXT`,
    `LINK_EXPIRED_TEXT` (for `?refresh=1`).
- `apps/web/src/lib/routes.ts`: `payoutsPath = "/dashboard/payouts"`,
  `payoutsReturnPath = "/dashboard/payouts/return"`, `payoutsRefreshPath =
"/dashboard/payouts?refresh=1"`; extend `routes.unit.test.ts`.
- `apps/web/src/lib/permissions.ts`: `canManagePayouts(role) = role === "owner"`; extend
  `permissions.unit.test.ts`.
- `apps/web/src/lib/billing-tenant.ts`: give `loadOwnedTenant(supabase, next = planPath)` a
  `next` argument used in the login redirect (Plan callers unchanged); the payouts code passes
  `payoutsPath`. Keep the owner check through `canManageBilling` or switch to `canManagePayouts`
  for the payouts caller via a small `loadOwnedTenantFor` option; keep one function, no copy.

### 8. Web: Stripe Connect helpers `src/lib/connect-onboarding.ts`

With an injected `Stripe` client (as `billing-checkout.ts`):

- `connectAccountIdempotencyKey(tenantId) = connect-account-<tenant_id>`.
- `createExpressAccount({ stripe, tenantId, country, email })`: `stripe.accounts.create({ type:
"express", country, email: email ?? undefined, capabilities: { transfers: { requested: true } },
metadata: { tenant_id: tenantId } }, { idempotencyKey })`; returns the `acct_` id.
- `createOnboardingLink({ stripe, accountId, baseUrl })`: `stripe.accountLinks.create({ account,
type: "account_onboarding", refresh_url: base + payoutsRefreshPath, return_url: base +
payoutsReturnPath })`; returns the url (never cached, never logged).
- `createDashboardLink({ stripe, accountId })`: `stripe.accounts.createLoginLink(accountId)`;
  returns the url (never stored or logged).
- Unit tests with a fake client: exact params, idempotency key, metadata, transfers-only
  capability, urls built from `WEB_APP_URL`.

### 9. Web: server actions `src/app/dashboard/payouts/actions.ts`

Mirror `plan/actions.ts` (`"use server"`, `FormState`, `nextFormState`, log ids and Stripe error
types only):

- `startOnboarding(prev, formData)`: `loadOwnedTenant(supabase, payoutsPath)` (tenant from the
  session; any `tenant_id` field in the form is ignored); read the tenant's `stripe_account_id`
  under RLS. If null: validate `country` with `isConnectCountry` (else form error), create the
  account; else reuse the linked id (country ignored). Then `sendConnectEvent({ id:
connectLinkEventId, name: CONNECT_ACCOUNT_LINK, data: { tenant_id, account_id } })` (also when
  already linked: harmless, the job re-applies). Then create the Account Link and `redirect(url)`.
  Any failure (Stripe create, Inngest send, link create) returns `CONNECT_FAILED_TEXT`; nothing is
  written by the web app.
- `refreshStatus(prev)`: owner check; send `connect/account.refresh` with the minute id; return
  `REFRESH_SENT_TEXT` (or `REFRESH_FAILED_TEXT`).
- `openStripeDashboard(prev)`: owner check; no linked account or not `details_submitted` ->
  `NO_ACCOUNT_TEXT`; else create the login link and `redirect(url)`.
- `actions.unit.test.ts` (mock `@/lib/supabase/server`, `@/lib/billing-tenant`,
  `@/lib/connect-events`, `@/lib/stripe`, `next/navigation` as the plan test does): staff are
  redirected and Stripe and Inngest are never called; a forged `tenant_id` form field is ignored
  (calls use the session tenant); idempotency key is `connect-account-<tenant>`; the link event id
  is `connect-link-<tenant>-<acct>`; an unlinked tenant with a bad country gets the country error;
  a linked tenant skips account creation; Inngest send failure returns "Could not finish, try
  again" and creates no Account Link; Stripe failure returns the same; refresh event id carries the
  minute bucket; dashboard link refused without an account.

### 10. Web: pages

- `src/app/dashboard/payouts/page.tsx` (server, dynamic): `loadOwnedTenant(supabase,
payoutsPath)`; read `stripe_account_id` and the five columns from `tenant` (RLS; filter by the
  owned id only to pick the row) and `rpc("tenant_bookings_ready", { p_tenant_id })`; errors via
  `failOnDbError`. Render `<h1>Payouts</h1>`, the status sentence (`payoutsStatusText`), the
  `?refresh=1` hint (`LINK_EXPIRED_TEXT`), and the forms: not linked -> country select (the
  allowed list) + "Set up payouts"; linked but not ready -> "Continue setup"; always when linked ->
  "Refresh status"; `details_submitted` -> "Open Stripe dashboard".
- `src/app/dashboard/payouts/payouts-forms.tsx` (client, `useActionState` like `plan-forms.tsx`):
  the forms and a presentational `PayoutsStatus` component that takes `PayoutsState` and renders
  the status and which buttons show (so it can be DOM-tested without Supabase).
- `src/app/dashboard/payouts/return/page.tsx` (server, dynamic): owner check, send
  `connect/account.refresh` (minute id; a failed send shows `REFRESH_FAILED_TEXT` and a link
  back), render "Checking with Stripe" with `role="status"`, a link back to `payoutsPath`, and a
  `<meta httpEquiv="refresh" content="5;url=/dashboard/payouts">` so the owner lands on the status
  page; it never writes the tenant.
- `src/app/dashboard/layout.tsx`: owner-only `<Link href={payoutsPath}>Payouts</Link>` next to
  "Plan".
- `payouts-status.dom.test.tsx` (jsdom, `@testing-library/react`, `afterEach(cleanup)`, mock
  `next/navigation`): "Not set up" with country select and "Set up payouts"; not ready with reason
  words and "Continue setup" + "Refresh status"; ready shows "Ready to receive payouts" and "Open
  Stripe dashboard"; no raw secret or URL rendered.

### 11. Web: Connect webhook

- `src/lib/stripe-connect-webhook.ts`: `normalizeConnectEvent(event)` returns the
  `connect/account.updated` data for `account.updated` only (`account = event.data.object`;
  `transfers_active = account.capabilities?.transfers === "active"`, `payouts_enabled =
account.payouts_enabled === true`, `details_submitted = account.details_submitted === true`,
  `disabled_reason = account.requirements?.disabled_reason ?? null`, `tenant_hint =
uuidOrNull(account.metadata?.tenant_id)`, `created` ISO from `event.created`), else null.
  `handleStripeConnectWebhook({ body, signature, secret, send })` exactly like
  `handleStripeWebhook`: missing secret 500, missing or bad signature 400, other type 200
  `ignored`, send failure 500 (log `event_id` and error name only), else 200.
- `src/app/api/stripe/connect-webhook/route.ts`: `runtime = "nodejs"`, `dynamic =
"force-dynamic"`, raw `request.text()`, secret `process.env.STRIPE_CONNECT_WEBHOOK_SECRET`.
- Unit tests (sign payloads with `Stripe.webhooks.generateTestHeaderString` as the billing tests
  do): valid `account.updated` sends id `stripe-<evt>` with normalized data; a non-uuid
  `metadata.tenant_id` becomes `null`; `account.application.deauthorized` and other types are 200
  `ignored` with no send; bad signature 400; missing header 400; missing secret 500; send failure
  500; route test passes body, header and secret through.

### 12. Agent: Stripe client and dependency

- `yarn workspace guest-communication-agent add stripe@^23.3.0` (same major as `apps/web`).
- `src/stripe/client.ts`: `isTestModeKey(key)` and `agentStripe(): Stripe` reading
  `STRIPE_SECRET_KEY` at call time; throws when missing or not `sk_test_` / `rk_test_` (message
  never includes the key).
- `tests/stripe/client.unit.test.ts`: accepts both prefixes, refuses `sk_live_`, `rk_live_`,
  empty and missing, and the error text does not contain the key.

### 13. Agent: events and jobs `src/connect/`

- `src/connect/events.ts` (LANDMINE comment pointing at `apps/web/src/lib/connect-events.ts`):
  zod schemas `connectAccountLinkDataSchema` (`tenant_id: z.guid()`, `account_id:
z.string().startsWith("acct_")`), `connectAccountRefreshDataSchema` (`tenant_id`),
  `connectAccountUpdatedDataSchema` (`event_id` `evt_`, `created` `z.iso.datetime()`,
  `account_id`, `tenant_hint` guid nullable, three booleans, `disabled_reason` nullable string).
- `src/connect/stripe-connect-account.ts`:
  - `type ConnectOutcome = "applied" | "duplicate" | "stale" | "unknown_account" | "not_linked"`
    (`not_linked` only for a refresh of a tenant with no account; no database call).
  - `applyStripeAccountStateRpc(client, args)`: `client.rpc("apply_stripe_account_state",
args)`; throws on error (Inngest retries); whitelists the returned outcome.
  - `accountReadiness(account: Stripe.Account)` -> the four fields (same mapping as the web
    normalizer).
  - `syncConnectAccount({ data, kind: "link" | "refresh", loadAccountId, retrieve, apply, now,
log })`: validate data (invalid -> `NonRetriableError`); account id from `data.account_id`
    (link) or `loadAccountId(tenant_id)` (refresh: service-role read of
    `tenant.stripe_account_id`; null -> `not_linked`); `retrieve` the account; if
    `account.metadata?.tenant_id !== tenant_id` log `[connect] account metadata mismatch` with
    `tenant_id` and `account_id` and throw `NonRetriableError`; then `apply({ event_id: null,
as_of: retrievedAt, account_id, tenant_hint: tenant_id, ...readiness })`. Log
    `unknown_account` and `stale` outcomes with ids only.
  - `applyConnectEvent({ data, apply, log })` for `connect/account.updated`: validate, call apply
    with the event's `event_id`, `created` and `tenant_hint`.
  - `stripeConnectAccountFunction = inngest.createFunction({ id: "stripe-connect-account",
triggers: [{ event: CONNECT_ACCOUNT_LINK }, { event: CONNECT_ACCOUNT_REFRESH }], concurrency:
{ limit: 1, key: "event.data.tenant_id" } }, ...)` with `step.run("load")` (refresh only),
    `step.run("retrieve")` returning `{ metadataTenantId, readiness, retrievedAt: new
Date().toISOString() }` (a serialisable result, captured once so replays keep the same
    `as_of`), and `step.run("apply")`.
  - `stripeConnectEventFunction = inngest.createFunction({ id: "stripe-connect-event", triggers:
[{ event: CONNECT_ACCOUNT_UPDATED }], concurrency: { limit: 1, key: "event.data.account_id" }
}, ...)` with `step.run("apply")`.
- Register both in `src/app/api/inngest/route.ts`.

### 14. Agent tests

- `tests/connect/stripe-connect-account.unit.test.ts` (fakes for `retrieve`, `apply`,
  `loadAccountId`, `log`): link applies with `event_id: null`, `tenant_hint = tenant_id`, `as_of`
  = the retrieval time and the readiness mapping (`capabilities.transfers = "active"` only counts
  as active; `"pending"` is false); metadata mismatch or missing metadata throws
  `NonRetriableError`, logs both ids and never calls `apply`; invalid data is non-retriable; an
  `apply` that throws a database error propagates as a plain (retriable) error;
  `applyStripeAccountStateRpc` throws on `error` and on an unknown outcome; refresh with no linked
  account returns `not_linked` without calling Stripe; `applyConnectEvent` passes the event id and
  `created`; `STRIPE_*` never appears in logs.
- `tests/connect/stripe-connect-account.integration.test.ts` (pattern of
  `tests/billing/stripe-billing-event.integration.test.ts`; skip through `localAgentStack` and
  `localServiceStack`; fixture tenant via `createFixtureTenant`, random `acct_it_<run>` ids, delete
  its `stripe_event` rows and the fixture in `afterAll`; Stripe is a mocked `retrieve`, never the
  real API): link -> `applied`, tenant linked and readiness stored; a signed-event apply with the
  same `evt_` twice -> `applied` then `duplicate` with columns unchanged; an event older than the
  API read -> `stale`; a mismatched metadata link leaves the tenant unlinked; a second fixture
  tenant hinting the same account gets `applied` on the first tenant (never relinked); with both
  readiness flags true, `rpc("tenant_bookings_ready")` as the owner is not reachable here (agent
  token) so check `tenant` columns directly.

### 15. Env examples

- `apps/web/.env.example`: `STRIPE_CONNECT_WEBHOOK_SECRET=whsec_replace_me` with a comment:
  server only, never `NEXT_PUBLIC_`; locally `stripe listen --forward-to
localhost:3011/api/stripe/webhook --forward-connect-to
localhost:3011/api/stripe/connect-webhook` prints one secret used for both variables; production
  has two endpoints and two secrets.
- `apps/guest-communication-agent/.env.example`: `STRIPE_SECRET_KEY=sk_test_replace_me` (test
  mode only, server only, used by the Connect job to read accounts).

### 16. Docs

- New `apps/web/app_docs/host-payouts-connect.md` (spec link, overview, why the web hands off to
  the agent, data model and `apply_stripe_account_state` outcomes and rules, `tenant_can_take_bookings`
  and `tenant_bookings_ready`, flows (onboarding, link and refresh job, signed events), Inngest
  events and ids, idempotency keys, environment, payouts page, tests, manual steps, known limits).
  Manual steps: `yarn supabase start`; root `yarn dev` (run by the human, not ADW); enable Connect
  (Express) in the Stripe test dashboard; `stripe listen --forward-to
localhost:3011/api/stripe/webhook --forward-connect-to
localhost:3011/api/stripe/connect-webhook`, copy the secret into both
  `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET`; open `/dashboard/payouts`, pick a
  country, "Set up payouts", fill Stripe's test data (test bank account, `000-000` SMS code),
  return, see "Ready to receive payouts" within a minute; press "Set up payouts" twice and check
  one account in Stripe; `stripe events resend <evt_id>` and see `duplicate`. Known limits: test
  keys only; a retry after Stripe's 24 hour idempotency window while unlinked creates a second
  account that is never linked (whichever reports first is linked, the other is refused by "never
  relink"); changing the country within 24 hours of a failed attempt is a Stripe idempotency error
  ("Could not finish"); refresh dedupe is per minute; the CLI's single secret locally versus two in
  production; Stripe CLI forwarding is not part of `yarn dev`.
- `supabase/app_docs/tenant-core-schema.md`: the five new columns, written only by the service
  role through `apply_stripe_account_state`; `stripe_account_id` is linked by that function only;
  the bookable rule.
- `apps/web/app_docs/host-billing.md`: `stripe_event` now also stores `account.updated` from
  `apply_stripe_account_state`, outcome list gains `unknown_account`, link to the new doc.
- `docs/design/multi-tenant.md` D5: Express accounts, transfers capability only, the bookable rule
  `private.tenant_can_take_bookings`, link to the new doc.
- `docs/conditional-docs.md`: append under the `apps/web` section after `host-billing.md`:
  `apps/web/app_docs/host-payouts-connect.md` with conditions: when changing `/dashboard/payouts`,
  Connect onboarding or `/api/stripe/connect-webhook`; when changing
  `apply_stripe_account_state`, the tenant `stripe_account_*` columns or
  `tenant_can_take_bookings`; when changing the agent's `stripe-connect-account` or
  `stripe-connect-event` functions (`src/connect/`).
- `packages/dev-stack/app_docs/one-command-local-dev.md`: unchanged (no new service).

### 17. Browser coverage for review

The profile says E2E is none, so the review phase checks from the diff, the plan and the test
output. If a reviewer opens the app, the paths are `/dashboard/payouts` (as owner: "Not set up",
country select, "Set up payouts"; as staff: redirected to `/dashboard` and no "Payouts" link) and
`/dashboard/payouts/return` ("Checking with Stripe"), desktop viewport (1280x800); the plain
server-rendered layout has no mobile-specific behaviour. The DOM test in task 10 covers the
states deterministically, so no `e2e/*.md` journey is added.

### 18. Validation

Run every command in `Validation Commands`; fix until all pass; finally check
`yarn check:em-dash`.

## Testing Strategy

### Unit Tests

- Web: `connect.unit.test.ts`, `connect-events.unit.test.ts`, `connect-onboarding.unit.test.ts`,
  `stripe-connect-webhook.unit.test.ts`, `connect-webhook/route.unit.test.ts`,
  `payouts/actions.unit.test.ts`, extended `stripe.unit.test.ts`, `routes.unit.test.ts`,
  `permissions.unit.test.ts`; DOM: `payouts/payouts-status.dom.test.tsx`.
- Agent: `tests/stripe/client.unit.test.ts`, `tests/connect/stripe-connect-account.unit.test.ts`.

### Test Coverage

- `supabase/tests/stripe_connect.test.sql` (pgTAP): catches an owner writing readiness columns,
  `authenticated` calling the apply function, a missing dedupe / stale guard, a relink of an
  already linked tenant, a missing `unknown_account` check value and a wrong bookable rule; all
  fail without the migration.
- `supabase/tests/stripe_connect_concurrent.test.sql` (pgTAP + dblink): catches the link race
  ending as `unknown_account` (fails without the re-lookup).
- `apps/web/src/lib/stripe-connect-webhook.unit.test.ts` and `connect-webhook/route.unit.test.ts`
  (Vitest unit): signature, ignored types, 500 on send failure and missing secret for the new
  route.
- `apps/web/src/app/dashboard/payouts/actions.unit.test.ts` (Vitest unit): owner check, tenant
  from session, idempotency key, link event id, failure message.
- `apps/web/src/app/dashboard/payouts/payouts-status.dom.test.tsx` (Vitest jsdom): the three page
  states and which buttons show.
- `apps/web/src/lib/stripe.unit.test.ts` (extended): Connect env works without `STRIPE_PRICE_PRO`.
- `apps/guest-communication-agent/tests/stripe/client.unit.test.ts` (Vitest unit): live keys
  refused in the agent.
- `apps/guest-communication-agent/tests/connect/stripe-connect-account.unit.test.ts` (Vitest unit):
  metadata check non-retriable, database error retriable, outcome whitelist, readiness mapping.
- `apps/guest-communication-agent/tests/connect/stripe-connect-account.integration.test.ts`
  (Vitest integration, local stack, mocked Stripe): the job and the SQL function together (link,
  duplicate, stale, never relink).

### Edge Cases

- Owner presses "Set up payouts" twice (same idempotency key, same account, same link event id).
- Inngest send fails after account creation; retry within 24 hours reuses the account.
- Retry after 24 hours while unlinked: a second account; only one is ever linked.
- Account link and `account.updated` race on the first link (concurrent pgTAP).
- `account.updated` redelivered (`duplicate`) and arriving after a newer API read (`stale`).
- Same-second `as_of` equals stored `synced_at`: applies (not stale).
- `metadata.tenant_id` missing, not a uuid, or another tenant: link job refuses; webhook hint null.
- Capability `transfers` `pending` or `inactive`: not ready; `payouts_enabled` false: not ready.
- `disabled_reason` null while not ready; unknown reason code.
- Refresh for a tenant with no linked account (`not_linked`).
- Staff, guests, strangers: no nav link, redirected from the page and from every action.
- Forged `tenant_id` in the form: ignored.
- Webhook for other event types (`ignored`), bad or missing signature, missing secret.
- Live keys in either app: refused.
- Country not in the allowed list: form error, no Stripe call.

## Acceptance Criteria

- An owner can start onboarding from `/dashboard/payouts`, finish it in Stripe test mode, return
  and see "Ready to receive payouts" within a minute (manual steps in the new doc).
- Pressing "Set up payouts" twice creates one account (idempotency key `connect-account-<tenant>`,
  unit-tested).
- A redelivered `account.updated` changes nothing (`duplicate`, pgTAP and integration tested).
- Staff, guests and strangers cannot open the payouts page or start onboarding; an owner cannot
  link an account to another tenant (metadata check plus never relink, tested).
- `tenant.stripe_account_id` and the five new columns are written only by the service role
  (`42501` for owners, pgTAP).
- `stripe_event` accepts `unknown_account`; the UNIQUE `tenant_stripe_account_id_key` refuses a
  second tenant (`23505`).
- `private.tenant_can_take_bookings` exists with the truth table tested; the page shows
  `bookings_ready` from `public.tenant_bookings_ready`.
- `apps/web/src` has no service role usage; no secret or URL from Stripe is logged or exposed as
  `NEXT_PUBLIC_`.
- Typecheck, lint, format, knip, unit and integration tests, build and `yarn supabase test db` pass;
  `yarn check:em-dash` passes.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types of both apps.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting of code, SQL-adjacent docs and the spec.
- `yarn knip` - no unused exports, files or dependencies (the new `stripe` dependency is used).
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit, DOM and (with the stack up) integration tests.
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps build without env.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, including `stripe_connect.test.sql` and `stripe_connect_concurrent.test.sql`.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - again after the reset, so the integration tests run against the new schema instead of skipping.
- `yarn check:em-dash` - no em-dash in any tracked file, this spec included.

## Notes

- New dependency: `stripe` in `apps/guest-communication-agent`
  (`yarn workspace guest-communication-agent add stripe@^23.3.0`, same major as `apps/web`).
- Stripe CLI forwarding is not added to `SERVICES` in `packages/dev-stack`: `yarn dev` would then
  require a Stripe login for every developer. The manual steps in the new doc cover it, so
  `one-command-local-dev.md` stays unchanged; adding it later is one `SERVICES` entry.
- `CONNECT_COUNTRIES` is a code constant in `apps/web/src/lib/connect.ts` (default list from the
  issue, pending the owner's confirmation in the M4 README open questions); the platform account
  must be able to transfer to each.
- `public.tenant_bookings_ready` is a small security definer wrapper because `private` functions
  are not callable by `authenticated`; it returns `null` for non-members. M4.3 calls
  `private.tenant_can_take_bookings` directly from its own SQL.
- No paid LLM eval runs: the agent's prompt and tools are unchanged.
- Commits: `feat(db): ...` for the migration and pgTAP, `feat(web): ...`,
  `feat(guest-communication-agent): ...`, no scope for docs/specs or a multi-workspace commit; no
  `--no-verify`.
- Never run root `yarn dev` or any dev server in the ADW run; the manual steps are for a human.
