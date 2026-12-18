# Patch: Complete spec step 16, document Stripe Connect host payouts

## Metadata

adw_id: `a0bc7aa8`
review_change_request: `Issue #1: Spec step 16 (Docs) is not implemented. git diff origin/develop --stat touches no documentation file: no apps/web/app_docs/host-payouts-connect.md, tenant-core-schema.md does not describe the five stripe_account_* columns or the bookable rule, host-billing.md does not mention account.updated or unknown_account, D5 in docs/design/multi-tenant.md does not mention Express, transfers-only or private.tenant_can_take_bookings, docs/conditional-docs.md has no Connect entry. Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-161-adw-a0bc7aa8-sdlc_planner-stripe-connect-host-payouts.md`
**Issue:** Step 16 (Docs) of the spec was never done. `git diff origin/develop --stat` lists no
documentation file. The new feature doc is missing, and the schema doc, the billing doc, D5 in the
design doc and the documentation index do not describe the Connect columns, functions, outcome and
flows added by migration `supabase/migrations/20261218011712_stripe_connect_account.sql`.
**Solution:** Documentation only, no code, SQL or test change. Create
`apps/web/app_docs/host-payouts-connect.md` and make targeted edits to the four existing docs
exactly as spec step 16 lists. Take every fact from the code already on this branch (paths below),
never from memory. Plain hyphens only.

## Files to Modify

- `apps/web/app_docs/host-payouts-connect.md` (new)
- `supabase/app_docs/tenant-core-schema.md`
- `apps/web/app_docs/host-billing.md`
- `docs/design/multi-tenant.md`
- `docs/conditional-docs.md`

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Create `apps/web/app_docs/host-payouts-connect.md`

Model the layout on `apps/web/app_docs/host-billing.md` (title, `**Specifications:**` list, an
issue/design line, then `##` sections, lines wrapped near 100 characters). Before writing, read the
sources so every name and id is exact: the migration
`supabase/migrations/20261218011712_stripe_connect_account.sql`, `apps/web/src/lib/connect.ts`,
`apps/web/src/lib/connect-events.ts`, `apps/web/src/lib/connect-onboarding.ts`,
`apps/web/src/lib/connect-tenant.ts`, `apps/web/src/lib/stripe-connect-webhook.ts`,
`apps/web/src/app/api/stripe/connect-webhook/route.ts`, `apps/web/src/app/dashboard/payouts/`
(page, actions, forms, `return/page.tsx`), `apps/guest-communication-agent/src/connect/` and
`src/stripe/client.ts`, both `.env.example` files and the test files in the branch diff. Sections:

- Title `# Host payouts: Stripe Connect Express onboarding (test mode)`; Specifications:
  `specs/issue-161-adw-a0bc7aa8-sdlc_planner-stripe-connect-host-payouts.md`; line
  `Issue #161 (M4.2). Design: docs/design/multi-tenant.md D4, D5 and section 8 "Payouts".`
- `## Overview`: owner creates an Express account from `/dashboard/payouts`, finishes Stripe-hosted
  onboarding, sees whether payouts are ready; guests cannot book yet (M4.3 uses the bookable rule).
- `## Why web hands off to the agent`: `apps/web` never uses the service role (D4); it calls Stripe
  with the secret key, verifies the webhook and sends Inngest events; the agent reads the account
  from Stripe and writes with the service role through `apply_stripe_account_state`.
- `## Data model`: the migration path; the five `tenant` columns
  (`stripe_account_transfers_active`, `stripe_account_payouts_enabled`,
  `stripe_account_details_submitted` booleans default false, `stripe_account_disabled_reason`,
  `stripe_account_synced_at`), service role writes only, members read via the tenant select policy,
  an owner update is `42501`; `stripe_event` gains outcome `unknown_account` and now records
  `account.updated`.
- `## apply_stripe_account_state`: outcomes `applied`, `duplicate`, `stale`, `unknown_account`
  and the rules: dedupe by `event_id` in `stripe_event` (null for API reads), lock by account, link
  by `tenant_hint` only an unlinked tenant (never relink), re-lookup after the hint update (as in
  issue #85), stale only when `as_of` is strictly older than `stripe_account_synced_at` (equal
  applies), null `as_of` or `account_id` raises `22004` and rolls back the `stripe_event` row.
- `## Bookable rule`: `private.tenant_can_take_bookings(tenant_id)` (linked and transfers active and
  payouts enabled; false for an unknown tenant; service role only) and the security definer wrapper
  `public.tenant_bookings_ready(tenant_id)` for members (`null` for a non-member), shown on the page.
- `## Flows`: onboarding (create Express account with only the `transfers` capability requested,
  `metadata.tenant_id`, idempotency key `connect-account-<tenant_id>`; send `connect/account.link`;
  fresh Account Link; redirect); return page sends `connect/account.refresh` and shows "Checking with
  Stripe"; link and refresh job `stripe-connect-account` (retrieve, check `metadata.tenant_id`,
  mismatch is non-retriable, apply with `event_id = null` and `as_of` = retrieval time); signed
  events via `/api/stripe/connect-webhook` (`STRIPE_CONNECT_WEBHOOK_SECRET`, only `account.updated`,
  others 200 `ignored`) and job `stripe-connect-event`. Login link created on click.
- `## Inngest events and ids`: `connect/account.link` id `connect-link-<tenant_id>-<account_id>`,
  `connect/account.refresh` id `connect-refresh-<tenant_id>-<UTC minute>`,
  `connect/account.updated` id `stripe-<evt_id>`; concurrency keys (`event.data.tenant_id` for
  `stripe-connect-account`, `event.data.account_id` for `stripe-connect-event`), as in the code.
- `## Idempotency keys`: `connect-account-<tenant_id>` (Stripe, 24 hours).
- `## Environment`: web `STRIPE_SECRET_KEY`, `STRIPE_CONNECT_WEBHOOK_SECRET` (server only, never
  `NEXT_PUBLIC_`), the `stripeEnv()` split so Connect does not need `STRIPE_PRICE_PRO`; agent
  `STRIPE_SECRET_KEY` (only `sk_test_` / `rk_test_` accepted, the error never prints the key);
  `CONNECT_COUNTRIES` is a code constant in `apps/web/src/lib/connect.ts`.
- `## Payouts page`: owner only (staff redirected, no nav link); states and buttons as in
  `payouts-forms.tsx` and `page.tsx` ("Set up payouts" / "Continue setup", "Refresh status", "Open
  Stripe dashboard", country select, "Ready to receive payouts").
- `## Tests`: the unit, DOM and integration test files in the diff (web and agent) and pgTAP
  `supabase/tests/stripe_connect.test.sql` and `stripe_connect_concurrent.test.sql`.
- `## Manual steps (local, Stripe test mode)`: `yarn supabase start`; root `yarn dev` (run by a
  human, never by ADW); enable Connect (Express) in the Stripe test dashboard;
  `stripe listen --forward-to localhost:3011/api/stripe/webhook --forward-connect-to localhost:3011/api/stripe/connect-webhook`
  and copy its one secret into both `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET`;
  open `/dashboard/payouts`, pick a country, "Set up payouts", fill Stripe's test data (test bank
  account, `000-000` SMS code), return, see "Ready to receive payouts" within a minute; press "Set
  up payouts" twice and check there is one account in Stripe; `stripe events resend <evt_id>` and
  see `duplicate`.
- `## Known limits`: test keys only; a retry after Stripe's 24 hour idempotency window while still
  unlinked creates a second account that is never linked (first to report is linked, the other is
  refused by never relink); changing the country within 24 hours of a failed attempt is a Stripe
  idempotency error ("Could not finish"); refresh dedupe is per minute; one CLI secret locally versus
  two endpoints and two secrets in production; Stripe CLI forwarding is not part of `yarn dev`.

### Step 2: Update `supabase/app_docs/tenant-core-schema.md`

- In `## Tables`, extend the `tenant` bullet (line 29 to 30): `stripe_account_id` is linked only by
  `public.apply_stripe_account_state`; add the five `stripe_account_*` readiness columns, written only
  by the service role through that function (issue #161); and the bookable rule
  `private.tenant_can_take_bookings` (linked, transfers active, payouts enabled) with the member
  wrapper `public.tenant_bookings_ready`. Link `apps/web/app_docs/host-payouts-connect.md`.
- In `## Invariants` (line 71), name the five new columns next to `plan` and `stripe_account_id` as
  columns an owner update fails on with `42501`.

### Step 3: Update `apps/web/app_docs/host-billing.md`

- In `## Data model`, the `stripe_event` bullet (line 58 to 60): it also records `account.updated`
  events from `apply_stripe_account_state` (Connect, issue #161), and the outcome list becomes
  `applied`, `stale`, `unknown_customer`, `ignored`, `unknown_account` (`unknown_account` only from
  Connect events). Add a link to `apps/web/app_docs/host-payouts-connect.md`.

### Step 4: Extend D5 in `docs/design/multi-tenant.md`

- After the `Connect type: separate charges and transfers ...` rule (around line 499), add a bullet:
  as built in M4.2 (issue #161), hosts use Stripe Express accounts with only the `transfers`
  capability requested; a tenant can take paid bookings only when
  `private.tenant_can_take_bookings(tenant_id)` is true (account linked, transfers active, payouts
  enabled); see `apps/web/app_docs/host-payouts-connect.md`.

### Step 5: Index entry in `docs/conditional-docs.md` and checks

- In the `## apps/web` section, insert directly after the `apps/web/app_docs/host-billing.md`
  entry (before the blank line and `unit-calendars.md`), same format:
  - `apps/web/app_docs/host-payouts-connect.md`
    - Conditions:
      - When changing `/dashboard/payouts`, Connect onboarding or `/api/stripe/connect-webhook`
      - When changing `apply_stripe_account_state`, the tenant `stripe_account_*` columns or `tenant_can_take_bookings`
      - When changing the agent's `stripe-connect-account` or `stripe-connect-event` functions (`src/connect/`)
- Run `yarn prettier --write` on the five files if `yarn prettier --check .` reports them.

## Validation

Execute every command to validate the patch is complete with zero regressions.

- `yarn prettier --check .` - formatting of the new and edited docs.
- `yarn check:em-dash` - no em-dash in any tracked file.
- `yarn knip` - unchanged (docs only), confirms nothing regressed.
- `git diff origin/develop --stat -- apps/web/app_docs supabase/app_docs docs` - lists all five doc files.
- `grep -n "host-payouts-connect" docs/conditional-docs.md docs/design/multi-tenant.md apps/web/app_docs/host-billing.md supabase/app_docs/tenant-core-schema.md` - each file links the new doc.

## Patch Scope

**Lines of code to change:** about 180 lines of Markdown (about 150 new doc, about 30 across four edits); no code
**Risk level:** low
**Testing required:** formatting and em-dash checks only; no code, SQL or test behaviour changes
