# Patch: Add the step 15 documentation for host billing (issue 60)

## Metadata

adw_id: `2e804397`
review_change_request: `Issue #1: Spec step 15 (Documentation) and the acceptance criterion that apps/web/app_docs/host-billing.md documents the manual steps (stripe listen, card 4242 4242 4242 4242) and is indexed in docs/conditional-docs.md cannot be found in the diff. Stale or missing: (1) docs/design/multi-tenant.md table rows, UNIQUE entries and D4 note; (2) supabase/app_docs/plan-limits-cost-tracking.md M2.4 wording and the plan-follow trigger as a tenant_quota writer; (3) apps/web/app_docs/login.md admin:set-plan warning; (4) apps/web/README.md env variables and Plan page; (5) conditional-docs pointers in the supabase and guest-communication-agent sections. Resolution: documentation edits only, as step 15 words it, no em-dashes, then yarn prettier --write . Severity: blocker`

## Issue Summary

**Original Spec:** `specs/issue-60-adw-2e804397-sdlc_planner-stripe-billing-tenant-plan.md`
**Issue:** The implementation commit (`53d4b47`) changed code, migration and tests only. Step 15 of
the spec (Documentation) was skipped: no `apps/web/app_docs/host-billing.md`, no index entry, and
five existing documents still describe the world before Stripe billing.
**Solution:** Documentation-only edits that follow step 15 exactly: write the feature doc, index it,
and update the five stale documents. No code, migration or test changes.

## Files to Modify

- `apps/web/app_docs/host-billing.md` (new)
- `docs/conditional-docs.md`
- `docs/design/multi-tenant.md`
- `supabase/app_docs/plan-limits-cost-tracking.md`
- `apps/web/app_docs/login.md`
- `apps/web/README.md`

Facts to use (read from the diff, do not invent): migration
`supabase/migrations/20261216113459_stripe_billing_subscription.sql` (columns, trigger
`tenant_plan_follow_quota`, `public.apply_stripe_event` outcomes `duplicate`, `unknown_customer`,
`ignored`, `stale`, `applied`, ordering rules in its `comment on function`); agent function id
`stripe-billing-event` in `apps/guest-communication-agent/src/billing/stripe-billing-event.ts`
(event name `BILLING_STRIPE_EVENT` in `src/billing/events.ts`, Inngest id `stripe-<evt_id>`);
web files `src/app/api/stripe/webhook/route.ts`, `src/lib/stripe-webhook.ts`,
`src/lib/billing-checkout.ts` (idempotency key `checkout-<tenant>-<request_id>`), `src/lib/billing.ts`,
`src/lib/stripe.ts` (only `sk_test_` keys accepted), `src/app/dashboard/plan/` (owner-only page,
`return/page.tsx`); env `STRIPE_SECRET_KEY`, `STRIPE_PRICE_PRO`, `STRIPE_WEBHOOK_SECRET`,
`WEB_APP_URL` (`apps/web/.env.example`); `scripts/admin-set-plan.ts` warning.

## Implementation Steps

IMPORTANT: Execute every step in order, top to bottom.

### Step 1: Write `apps/web/app_docs/host-billing.md`

- Sections, short and factual: Overview; Why the webhook hands off to the agent (no service role
  in `apps/web/src`; web verifies the signature and sends `BILLING_STRIPE_EVENT` with id
  `stripe-<evt_id>`; the agent's `stripe-billing-event` function calls `apply_stripe_event` with the
  service role, D4); Data model (`tenant.stripe_customer_id` UNIQUE, `tenant_subscription` with
  UNIQUE `stripe_subscription_id`, member read and service role write, `stripe_event` with
  `processed_at`, `outcome`, service role only); `apply_stripe_event` outcomes and ordering rule
  (copy the meaning from the function comment); Quota follow trigger (`tenant_plan_follow_quota`:
  current month's `tenant_quota.included` and `overage_percent` follow, `used` and `warned_at`
  kept, no row created); Status to plan mapping (`active`, `trialing`, `past_due` give `pro`,
  everything else `free`); Idempotency keys (Checkout `checkout-<tenant>-<request_id>`, Stripe
  event id, Inngest id); Env variables (the four above, test keys only); Plan page
  (`/dashboard/plan`, owner only, Upgrade to Pro, Manage billing) and return page
  (`/dashboard/plan/return`, says "processing" or "cancelled", never changes the plan); Admin
  script warning; Tests (list the test files from the spec Testing Strategy that exist in the
  diff); Known limits (only `sk_test_` keys, no production setup, a failed Inngest run is replayed
  in Inngest or with `stripe events resend`, top-up open).
- Manual steps, numbered exactly as spec step 15 lists them (1 to 6): `yarn supabase start` and
  root `yarn dev`; Stripe test product "Pro" and the env values; `stripe listen --forward-to
localhost:3011/api/stripe/webhook --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted`
  and copy `whsec_...` into `STRIPE_WEBHOOK_SECRET`; pay with card `4242 4242 4242 4242` (any
  future date, any CVC) and see `Pro`; cancel in the Portal (or `stripe subscriptions cancel <sub>`)
  and see `Free`; `stripe events resend <evt_id>` and see `duplicate`, plan unchanged.

### Step 2: Index it in `docs/conditional-docs.md`

- Append at the end of `## apps/web` (after the `integration-test-fixture.md` entry):
  `- \`apps/web/app_docs/host-billing.md\``with Conditions: when changing the Plan page,
Checkout, Portal or`/api/stripe/webhook`; when changing `apply_stripe_event`,
`tenant_subscription`, `stripe_event`or who writes`tenant.plan`; when running `admin:set-plan`
  on a subscribed tenant.
- At the end of `## supabase` (after the `plan-limits-cost-tracking.md` conditions) add one line:
  `- \`apps/web/app_docs/host-billing.md\` - when changing `tenant_subscription`, `stripe_event`,
  `apply_stripe_event` or the `tenant_plan_follow_quota` trigger`.
- At the end of `## apps/guest-communication-agent` (after the `outbox-email-notifications.md`
  conditions) add one line: `- \`apps/web/app_docs/host-billing.md\` - when changing the
  `stripe-billing-event` function or `src/billing/`.

### Step 3: Update `docs/design/multi-tenant.md` (D2 and D4)

- D2 Tables: `tenant` row adds `stripe_customer_id`; new row after `tenant_member`:
  `tenant_subscription` | `tenant_id` (primary key), `stripe_subscription_id`, `status`,
  `current_period_end`, `cancel_at_period_end`, `stripe_event_created`, `updated_at`;
  `stripe_event` row adds `processed_at`, `outcome` (applied, stale, unknown_customer, ignored).
- D2 UNIQUE table: add `tenant.stripe_customer_id` (two tenants billed to one Stripe customer) and
  `tenant_subscription.stripe_subscription_id` (one subscription granting a plan to two tenants).
- D4: after the M1.3 decision bullet add one bullet: "Decision (M2.4): the billing webhook is
  verified in `apps/web` (no service role there) and handed off through Inngest; the agent's
  `stripe-billing-event` system job applies it with the service role through `apply_stripe_event`.
  See `apps/web/app_docs/host-billing.md`."

### Step 4: Update `supabase/app_docs/plan-limits-cost-tracking.md`, `apps/web/app_docs/login.md`, `apps/web/README.md`

- plan-limits: in the `tenant_quota` bullet replace "when M2.4 changes a plan mid-month it must
  update both on the current month together" with the trigger `tenant_plan_follow_quota` doing it
  (webhook and `admin:set-plan` alike), and add it to "Written only by ..."; in `## admin:usage`
  replace "until Stripe comes with M2.4" with a statement that the constant stays the report's
  price (Stripe billing is built, see `apps/web/app_docs/host-billing.md`); Known limits: replace
  "Stripe, plan prices and top-up are M2.4." with "Stripe billing (`pro` subscription) is built,
  see `apps/web/app_docs/host-billing.md`; top-up and plans beyond `pro` are still open."
- login.md `## Admin plan script`: add a bullet that the script prints a warning to stderr when the
  tenant has a `tenant_subscription` that grants `pro` (the next webhook may overwrite the plan) and
  still applies the update; replace "M2 billing replaces it." with "Stripe billing is now the
  normal path; this is a support tool (`app_docs/host-billing.md`)."
- README.md: in `## Pages` add `- \`/dashboard/plan\`: owner only, the plan and usage, "Upgrade to
  Pro" (Stripe Checkout) and "Manage billing" (Customer Portal).`; in `## Local setup`add one
line that billing needs`STRIPE_SECRET_KEY`(test key),`STRIPE_PRICE_PRO`,
`STRIPE_WEBHOOK_SECRET`and`WEB_APP_URL`, with the steps in `app_docs/host-billing.md`.
- `.adw/project.md`: confirm no change is needed; do not edit it.

### Step 5: Format and check

- `yarn prettier --write .`, then the validation commands below. Use no em-dash anywhere.

## Validation

- `yarn prettier --check .`
- `grep -rn "$(printf '\342\200\224')" specs/patch/patch-adw-2e804397-add-host-billing-docs.md apps/web supabase docs --include=*.md` - must print nothing.
- `grep -n "host-billing.md" docs/conditional-docs.md` - three lines (apps/web entry, supabase and guest-communication-agent pointers).
- `grep -n "4242 4242 4242 4242\|stripe listen" apps/web/app_docs/host-billing.md` - both present.
- `grep -n "M2.4" supabase/app_docs/plan-limits-cost-tracking.md` - must print nothing that says Stripe is still to come.

## Patch Scope

**Lines of code to change:** about 180 lines of Markdown (about 140 new in host-billing.md, about 40 edited elsewhere); no code.
**Risk level:** low
**Testing required:** formatting check and the grep checks above; no code changed, so typecheck, lint, unit, build and pgTAP are unaffected.
