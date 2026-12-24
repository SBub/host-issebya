# Feature: M4.6 Transfers to the host after check-out

## Metadata

issue_number: `165`
adw_id: `c209992a`
issue_json: `{"number":165,"title":"M4.6 Transfers to the host after check-out"}` (body: see GitHub issue #165; it is summarised in full below)

## Feature Description

The platform charges the guest with separate charges and transfers (D5). Until now the guest's money
stays on the platform balance and the host is never paid. This slice adds:

- Transfer bookkeeping on `public.booking` (status, Stripe transfer id, amount, time, last error,
  claim time), with every invariant in the database: one Stripe transfer pays one booking (UNIQUE
  `booking.stripe_transfer_id`), the amount is always `total_cents - platform_fee_cents`, and
  `transfer_status` only moves forward.
- Service-role SQL functions to claim due bookings (`for update skip locked`, the property's local
  "today"), record a transfer idempotently, release a claim when the host's Stripe account is not
  ready (queuing one "finish your Stripe setup" email per tenant per day), skip a zero amount, and
  note a Stripe error on a claimed row.
- An hourly Inngest cron `booking-transfers` in `apps/guest-communication-agent` that, per claimed
  booking, looks for an existing transfer by `transfer_group = <booking_id>` before creating one
  (with the idempotency key `booking-transfer-<booking_id>` and `source_transaction = <charge id>`),
  then records it. A crash between the Stripe call and the database write, a retry on a later day,
  or two runs at once never transfer twice.
- A new outbox kind `host_payout_blocked` and its email.
- The host sees it: a "Payout" column on `/dashboard/bookings` and the last 20 transfers on
  `/dashboard/payouts` with the note "Stripe sends the money to your bank on its own schedule."

## User Story

As a host who takes paid bookings through the platform
I want my share of each finished stay sent to my Stripe account automatically, exactly once
So that I get paid for every stay without chasing the platform, and never see a double or missing payout

## Problem Statement

- Paid bookings sit on the platform balance; hosts are never paid.
- A transfer is money leaving the platform: a retry, a crash between the Stripe call and the
  database write, or two job runs at once must never transfer twice.
- Stripe keeps idempotency keys for only 24 hours, so "idempotency key = booking id" (D5) alone does
  not protect a retry on a later day.
- A host whose Connect account is not (or no longer) ready must not lose the payout, and must be
  told, without being spammed.

## Solution Statement

Three layers of protection, each of which alone prevents a double transfer in its own failure mode:

1. **Database claim.** `claim_due_transfers` moves rows `none -> pending` under
   `for update skip locked`, so two concurrent runs never get the same booking. A `pending` row is
   re-claimed only once its `transfer_claimed_at` is more than 1 hour old (a crashed run).
2. **Stripe lookup before create.** Before every create the job lists transfers with
   `transfer_group = <booking_id>`. An existing transfer to the same destination is recorded instead
   of creating a new one; this covers a crash after Stripe created the transfer, on any later day.
3. **Stripe idempotency key** `booking-transfer-<booking_id>` covers a create retried within 24
   hours whose earlier response was lost (the list may not yet show it).
4. **Database record.** `record_transfer` is a no-op for the same id, raises for a different id on
   a transferred booking, and UNIQUE `booking_stripe_transfer_id_key` refuses one transfer paying two
   bookings.

The amount is never computed in JavaScript: `claim_due_transfers` writes
`transfer_amount_cents = total_cents - platform_fee_cents` and a CHECK constraint holds it to that
value; the job sends the claimed integer as is.

The cron runs hourly at minute 17 with concurrency 1. Each booking is its own `step.run`; a step
that still fails after Inngest's retries is caught in the handler, its error is written to the row
(`note_transfer_error`, row stays `pending`), and the batch continues. The next hourly claim after
1 hour picks the row up again. `onFailure` only logs (with no booking ids known for a failed claim,
there is nothing to write; claimed rows stay `pending` and are re-claimed after 1 hour).

**Deviations from the issue text, decided here (record them in the docs and the PR):**

- A dedicated `transfer_claimed_at timestamptz` column instead of `updated_at` for the 1 hour
  re-claim: `updated_at` is rewritten by `moddatetime` on every booking update (a cancellation, a
  payment change), which would silently postpone a re-claim, and pgTAP cannot backdate it (the
  trigger overwrites any value). `updated_at` still moves (moddatetime) when the claim is written.
- `skip_transfer` acts on `none` **or** `pending`: the job only sees claimed (`pending`) rows, so
  `none -> skipped` alone could never be used by it. Moves allowed: `none -> skipped` and
  `pending -> skipped`, only for a zero amount.
- `claim_due_transfers` also returns `stripe_payment_intent_id`: `payment.stripe_charge_id` may be
  null (M4.4 stores a null charge when the intent had none yet); then the job reads the latest charge
  of the intent from Stripe (`retrieveLatestChargeId`, already in `stripe-booking-event.ts`) for
  `source_transaction`, and throws (retry) when there is still none.
- `claim_due_transfers` gains a test-only `only_tenant uuid default null` (as `claim_outbox` did in
  `20261216070433_outbox_claim_test_scope.sql`) so the agent integration test never claims another
  checkout's or the seed's bookings on a shared local stack. The cron passes none.
- A fifth function `note_transfer_error(booking_id, error)` writes `transfer_last_error` on a
  `pending` row after a Stripe error (the issue's "onFailure leaves the row pending with
  transfer_last_error").
- `pending -> none` is allowed by the trigger only when the new row has a non-null
  `transfer_last_error`, so a released claim always says why; `release_transfer_claim` is the only
  writer that does this.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md` - repo conventions (Yarn only, conventional commits, lefthook, docs pattern).
- `.adw/project.md` - workspaces, commands, protected actions (local Supabase only, no dev servers).
- `docs/conditional-docs.md` - documentation index; add the new doc and update existing entries.
- `docs/design/multi-tenant.md` - D5 (payout job, UNIQUE `booking.stripe_transfer_id`, "check
  Stripe's limits on how long funds may be held"), section 7 (testing plan), section 8 (payouts).
  Update D5's payout block.
- `supabase/migrations/20261218003505_booking_ical_export.sql` - `public.booking`, its triggers
  (`booking_refuse_frozen_change` lists frozen columns; the new columns are not in it, so they are
  writable; `booking_check_status_move` is the model for the new transfer move trigger),
  `booking_event` (type `transferred` already allowed), grants.
- `supabase/migrations/20261218020029_booking_hold_checkout.sql` - `public.payment` (status `paid`,
  `refund_pending`, `refunded`; `stripe_charge_id`, `stripe_payment_intent_id`), the 90 day booking
  window (`p_check_out > private.unit_local_today(p_unit_id) + 90`), lock order notes.
- `supabase/migrations/20261218025442_booking_payment_confirm.sql` - latest `outbox_kind_check`
  (copy the full list and add `host_payout_blocked`), `grant usage on schema private to service_role`,
  the `security invoker` + service-role-only pattern, outbox insert with
  `on conflict on constraint outbox_dedupe_key_key do nothing`.
- `supabase/migrations/20261218033310_booking_no_service_role_delete.sql` - latest booking grants.
- `supabase/migrations/20261218042318_booking_hold_expiry_refund.sql` (M4.5, issue #164) - the
  LATEST `outbox_kind_check` (copy this list, it adds `guest_booking_refunded`), the repo-wide lock
  order (unit row, then booking row, then payment row), `public.claim_expired_holds` /
  `claim_unsettled_bookings` (the newest claim function pattern), `outbox_booking_refund_email`
  (a recent outbox context function). Facts this plan relies on: only an `open` or `expired`
  payment ever moves to `refund_pending` (a `paid` one never does), and a late payment can
  re-confirm an expired booking (`reconfirmed`), which then is `confirmed` + `paid` and becomes due
  for a transfer like any other.
- `supabase/migrations/20261218011712_stripe_connect_account.sql` - `tenant.stripe_account_id`,
  `stripe_account_transfers_active`, `private.tenant_can_take_bookings`.
- `supabase/migrations/20261216203321_availability_quote.sql` - `private.unit_local_today(unit_id)`
  (execute revoked from public; needs a grant to service_role for the invoker functions).
- `supabase/migrations/20261216070433_outbox_claim_test_scope.sql` - the `only_tenant` test-scope
  pattern.
- `supabase/migrations/20261216080914_plan_limits_cost_tracking.sql` - `outbox_host_quota_email`,
  the model for `outbox_payout_blocked_email(tenant_id)`.
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants`, `authenticate_as`, etc.
- `supabase/tests/booking_payment.test.sql` - the model for the new pgTAP file (local_day helper,
  service role calls, grants, isolation).
- `supabase/tests/booking_payment_concurrent.test.sql`, `supabase/tests/outbox_claim_concurrent.test.sql`
  - dblink setup and committed fixture pattern for the concurrent claim test.
- `supabase/tests/rls_enabled.test.sql` - no new table, but check it still passes.
- `supabase/seed.sql` - the seeded confirmed booking has no payment row, so it is never claimed.
- `supabase/app_docs/booking-schema.md` - add the transfer columns and functions.
- `apps/guest-communication-agent/AGENTS.md`, `apps/guest-communication-agent/ENGINEERING.md` -
  app conventions (comments only for landmines, integration test rules, Inngest functions).
- `apps/guest-communication-agent/src/stripe/client.ts` - `agentStripe()`, the test-key guard; the
  only way to get a Stripe client.
- `apps/guest-communication-agent/src/bookings/stripe-booking-event.ts` - the model for a
  Stripe-driven job (injected deps, RPC wrappers that throw, outcome lists, logs of ids only),
  `retrieveLatestChargeId`.
- `apps/guest-communication-agent/src/bookings/booking-db.ts` - typed wrappers of the booking
  functions (take a `SupabaseClient`, throw on a database error or an unexpected return value);
  put the new transfer RPC wrappers here, in the same style.
- `apps/guest-communication-agent/src/bookings/hold-sweeper.ts` - the closest model for the new
  cron: `inngest.createFunction({ id, triggers: [{ cron }], concurrency: { limit: 1 } })`, a claim
  step, one `step.run` per claimed booking, counts logged, injected `*Deps` with a `live*Deps()`
  factory.
- `apps/guest-communication-agent/src/bookings/booking-refund.ts` - the model for money leaving the
  platform: `createOrReuseRefund` lists existing Stripe objects before creating (with its LANDMINE
  comment on the 24 hour idempotency window), `onFailure` that records the failure through a step.
  `booking-transfers.ts` mirrors this for transfers (`createOrReuseTransfer`); reference that
  LANDMINE tersely instead of restating it.
- `apps/guest-communication-agent/tests/bookings/hold-sweeper.unit.test.ts`,
  `booking-refund.unit.test.ts`, `booking-expiry.integration.test.ts` - the newest unit and
  integration test models (fake deps, admin fixtures on the local stack).
- `apps/guest-communication-agent/app_docs/booking-hold-expiry-refund.md` - M4.5 doc; the new
  transfers doc links to it for the refund side.
- `apps/guest-communication-agent/src/tenant-agent/reservation-sweeper.ts` - another hourly cron.
- `apps/guest-communication-agent/src/connect/stripe-connect-account.ts` - `NonRetriableError` use.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts` - register the new function.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts`, `src/outbox/process-outbox.ts`,
  `src/outbox/emails.ts`, `src/outbox/outbox-worker.ts` - add the `host_payout_blocked` kind, its
  context loader, plan and email.
- `apps/guest-communication-agent/tests/bookings/stripe-booking-event.unit.test.ts` and
  `.integration.test.ts` - the models for the new tests; `tests/tenant-agent/fixture-tenant.ts`,
  `tests/tenant-agent/local-stack.ts`, `tests/outbox/local-service-stack.ts`,
  `tests/tenant-agent/memoizing-step.ts` (a fake `step` for unit tests).
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`,
  `tests/outbox/process-outbox.unit.test.ts`, `tests/outbox/outbox-db.unit.test.ts` - extend for the
  new kind.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - add the new kind.
- `apps/web/AGENTS.md` - anon key only, `failOnDbError`, no tenant filter where RLS decides, `@/`
  imports, `*.dom.test.tsx` rules.
- `apps/web/src/app/dashboard/bookings/page.tsx`, `page.unit.test.ts` - the bookings table; add the
  Payout column.
- `apps/web/src/lib/booking-lists.ts`, `booking-lists.unit.test.ts` - row shapes, parsers and
  loaders; add the transfer fields, payment status and `payoutText`.
- `apps/web/src/app/dashboard/payouts/page.tsx`, `payouts-forms.tsx`, `payouts-status.dom.test.tsx`
  - the payouts page; add the recent transfers list.
- `apps/web/src/lib/connect-tenant.ts` - `loadPayoutsTenant` (owner only).
- `apps/web/src/lib/bookings.ts` (`formatStayDate`), `apps/web/src/lib/unit-display.ts`
  (`formatPrice`), `apps/web/src/lib/db-errors.ts` (constraint-name mapping pattern).
- `apps/web/src/testing/fake-supabase.ts` - the fake client for page unit tests.
- `apps/web/app_docs/host-payouts-connect.md` - add the payout column and list.

### New Files

- `supabase/migrations/<timestamp>_booking_transfers.sql` - created with
  `yarn supabase migration new booking_transfers`.
- `supabase/tests/booking_transfer.test.sql` - pgTAP: columns, constraints, moves, functions,
  grants, isolation.
- `supabase/tests/booking_transfer_concurrent.test.sql` - pgTAP with dblink: two concurrent claims.
- `apps/guest-communication-agent/src/bookings/booking-transfers.ts` - the cron, the per-booking
  transfer logic and the RPC wrappers.
- `apps/guest-communication-agent/tests/bookings/booking-transfers.unit.test.ts`
- `apps/guest-communication-agent/tests/bookings/booking-transfers.integration.test.ts`
- `apps/guest-communication-agent/app_docs/booking-transfers.md`
- `apps/web/src/lib/payout-transfers.ts` and `apps/web/src/lib/payout-transfers.unit.test.ts` -
  parser and loader of the recent transfers list.
- `apps/web/src/app/dashboard/payouts/recent-transfers.tsx` and
  `apps/web/src/app/dashboard/payouts/recent-transfers.dom.test.tsx` - the list component.

## Implementation Plan

### Phase 1: Foundation

One new migration: the transfer columns and constraints on `public.booking`, the move trigger, the
partial index, the `host_payout_blocked` outbox kind, the five service-role functions and the email
context function, plus the two pgTAP files. Confirm Stripe's fund holding limit for separate charges
and transfers (use the `stripe:stripe-docs` skill; do not guess) and write it into the design doc.

### Phase 2: Core Implementation

The agent's `booking-transfers` cron with injected dependencies (claim, Stripe list, Stripe create,
charge lookup, record, release, skip, note error, logger) so unit tests drive every branch without
Stripe or a database; the RPC wrappers; registration in the Inngest route; the
`host_payout_blocked` outbox email.

### Phase 3: Integration

The host dashboard: the Payout column on `/dashboard/bookings` and the recent transfers on
`/dashboard/payouts`, read through RLS with the user's session. Docs: new
`booking-transfers.md`, updates to `booking-schema.md`, `host-payouts-connect.md`,
`outbox-email-notifications.md`, D5 of the design doc and `docs/conditional-docs.md`.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before writing

- Read `docs/design/multi-tenant.md` D5 and section 7, `supabase/app_docs/booking-schema.md`,
  `apps/guest-communication-agent/AGENTS.md` and `ENGINEERING.md`, `apps/web/AGENTS.md`,
  `apps/web/app_docs/host-payouts-connect.md`, `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.
- Confirm through the Stripe docs (`stripe:stripe-docs` skill) the holding limit of funds on the
  platform before a transfer with separate charges and transfers, and how `source_transaction`
  behaves while the charge's funds are pending. Write down the confirmed facts for task 14. Expected
  context: a booking's check-out is at most 90 days after the hold (`create_booking_hold` refuses a
  later check-out), so the transfer runs within about 90 days of the charge; state what Stripe allows
  and whether that fits.

### 2. Migration: columns, constraints, trigger, index

- `yarn supabase migration new booking_transfers`. Header comment in the repo's numbered style
  (issue #165, D2, D4, D5), including the lock order: `claim_due_transfers` locks booking rows only
  (`for update of k skip locked`; the payment and tenant rows are read, never locked);
  `record_transfer`, `release_transfer_claim`, `skip_transfer`, `note_transfer_error` lock one
  booking row, then insert into `booking_event` / `outbox`. None of them locks a unit or payment
  row, so they fit the M4.5 order (unit, then booking, then payment) and no cycle exists with
  `private.confirm_booking_payment`, `private.settle_late_payment` or
  `release_booking_hold_system`.
- `alter table public.booking add column`:
  - `transfer_status text not null default 'none'`
  - `stripe_transfer_id text null`
  - `transfer_amount_cents bigint null`
  - `transfer_claimed_at timestamptz null`
  - `transferred_at timestamptz null`
  - `transfer_last_error text null`
- Named constraints, each on its own line:
  - `booking_transfer_status_check check (transfer_status in ('none', 'pending', 'transferred', 'skipped'))`
  - `booking_transfer_amount_check check (transfer_amount_cents is null or transfer_amount_cents = total_cents - platform_fee_cents)` (also implies `>= 0` through `booking_platform_fee_check`; add `transfer_amount_cents >= 0` explicitly in the same check for clarity)
  - `booking_transfer_id_check check ((transfer_status = 'transferred') = (stripe_transfer_id is not null))`
  - `booking_transferred_check check (transfer_status <> 'transferred' or (transferred_at is not null and transfer_amount_cents is not null))`
  - `booking_transfer_pending_check check (transfer_status <> 'pending' or (transfer_claimed_at is not null and transfer_amount_cents is not null))`
  - `booking_stripe_transfer_id_key unique (stripe_transfer_id)` (D5: one Stripe transfer pays one booking)
- `private.booking_check_transfer_move()` trigger function, `before update of transfer_status,
stripe_transfer_id, transfer_amount_cents on public.booking`:
  - same status: allowed (the re-claim `pending -> pending`), but `stripe_transfer_id` and
    `transfer_amount_cents` once non-null never change (raise 23514).
  - allowed moves: `none -> pending`, `pending -> transferred`, `none -> skipped`,
    `pending -> skipped`, `pending -> none` only when `new.transfer_last_error is not null`.
  - every other move raises 23514 (`booking transfer status cannot move from % to %`); `transferred`
    and `skipped` are final.
  - `revoke all ... from public`.
- Partial index `booking_transfer_due_idx on public.booking (end_date) where status = 'confirmed' and transfer_status in ('none', 'pending')` with a comment.
- Column comments for every new column (written only by the service role; members read through
  `booking_select_member`). Replace the table comment of `public.booking` to mention the transfer
  columns and moves. Note: `booking_select_guest` also lets the guest read their own booking rows;
  the transfer columns hold no secret (an id and amounts), state this in the comment.
- No grant changes on `booking` are needed (authenticated: select only; service role: select,
  insert, update). Verify with the pgTAP grant tests.

### 3. Migration: outbox kind, grants and functions

- `outbox_kind_check`: drop and re-add with the full list from the latest migration that defines
  it, `20261218042318_booking_hold_expiry_refund.sql` (`host_new_question`, `guest_host_answer`,
  `host_quota_warning`, `host_ical_feed_failing`, `guest_booking_confirmed`, `host_new_booking`,
  `guest_booking_refunded`), plus `host_payout_blocked`. Before writing, check with
  `grep -ln outbox_kind_check supabase/migrations/` that no later migration changed it again.
- `grant execute on function private.unit_local_today(uuid) to service_role;` (the invoker functions
  below need it; usage on schema private was granted in M4.4). Say so in a comment, like M4.4 did.
- `public.claim_due_transfers(batch_size integer default 50, only_tenant uuid default null)` returns
  `table (booking_id uuid, tenant_id uuid, amount_cents bigint, currency text, stripe_account_id text,
stripe_charge_id text, stripe_payment_intent_id text, transfers_active boolean)`, plpgsql,
  `volatile security invoker set search_path = ''`:
  - `batch_size` null or < 1 raises 22023; cap at 200.
  - One statement (CTE): pick `public.booking k join public.payment p on p.booking_id = k.id`
    where `k.status = 'confirmed'` and `p.status = 'paid'` and
    `k.end_date <= private.unit_local_today(k.property_unit_id)` and
    `(k.transfer_status = 'none' or (k.transfer_status = 'pending' and k.transfer_claimed_at < now() - interval '1 hour'))`
    and `(only_tenant is null or k.tenant_id = only_tenant)`, `order by k.end_date, k.id`,
    `limit batch_size`, `for update of k skip locked`; then
    `update public.booking set transfer_status = 'pending', transfer_claimed_at = now(),
transfer_amount_cents = k.total_cents - k.platform_fee_cents` and return joined with
    `public.tenant t` (`t.stripe_account_id`, `t.stripe_account_transfers_active`).
  - A refunded (`refund_pending`, `refunded`) or cancelled booking is never returned (payment not
    `paid` or booking not `confirmed`). A `pending` row whose booking was cancelled in between stays
    `pending` and is never returned again.
  - `revoke all ... from public, anon, authenticated; grant execute ... to service_role`.
  - Comment the function (`comment on function`) with the full contract.
- `public.record_transfer(booking_id uuid, transfer_id text) returns text`:
  - null args raise 22004; `transfer_id !~ '^tr_'` raises 22023.
  - `select ... for update` the booking; not found raises P0002.
  - `transfer_status = 'transferred'`: same id returns `'already_recorded'`; a different id raises
    P0001 `booking already transferred with another transfer`.
  - `transfer_status = 'pending'`: `update ... set transfer_status = 'transferred',
stripe_transfer_id = transfer_id, transferred_at = now(), transfer_last_error = null`; insert
    `booking_event` `transferred` with `{amount_cents: transfer_amount_cents, transfer_id}`; return
    `'recorded'`. A transfer id already on another booking raises 23505
    `booking_stripe_transfer_id_key` (from the UNIQUE).
  - any other status raises P0001 `booking transfer not claimed`.
  - service role only.
- `public.release_transfer_claim(booking_id uuid, error text) returns boolean`:
  - `pending -> none` with `transfer_last_error = error` (null or blank error raises 22004),
    `transfer_claimed_at = null`; false (nothing changed) when the row is not `pending`.
  - when released, insert outbox `host_payout_blocked`, payload `{tenant_id}`, dedupe key
    `'payout-blocked-' || tenant_id || '-' || to_char(now() at time zone 'UTC', 'YYYY-MM-DD')`,
    `on conflict on constraint outbox_dedupe_key_key do nothing` (UTC day, as the iCal failing email).
  - service role only.
- `public.skip_transfer(booking_id uuid, reason text) returns boolean`:
  - `none` or `pending` with `total_cents - platform_fee_cents = 0`: `transfer_status = 'skipped'`,
    `transfer_amount_cents = 0`, `transfer_last_error = reason`; true.
  - a positive amount raises 23514 `a positive transfer is never skipped`; already `skipped`
    returns false; `transferred` raises P0001.
  - service role only.
- `public.note_transfer_error(booking_id uuid, error text) returns boolean`: on a `pending` row only,
  sets `transfer_last_error = left(error, 500)`; false otherwise. Status unchanged. Service role only.
- `public.outbox_payout_blocked_email(tenant_id uuid)` returns
  `table (recipients text[], tenant_name text, account_ready boolean, waiting_count integer)`,
  `security definer` (reads `auth.users`), service role only, modelled on `outbox_host_quota_email`:
  recipients are the owners' emails (`tenant_member.role = 'owner'`; check the role column name in
  the tenant core migration), `account_ready = stripe_account_id is not null and
stripe_account_transfers_active`, `waiting_count` = bookings with `transfer_status = 'none'` and a
  non-null `transfer_last_error` and `status = 'confirmed'`. No row for an unknown tenant. Never a
  Stripe id.
- `yarn supabase start` then `yarn supabase db reset` to apply.

### 4. pgTAP: `supabase/tests/booking_transfer.test.sql`

Model on `booking_payment.test.sql` (`tests.seed_two_tenants()`, a `tests.local_day` style helper,
fixture bookings inserted as postgres with a `payment` row each, `tenant.stripe_account_id` and
`stripe_account_transfers_active` set directly). Cover, with `plan(n)` exact:

- Columns exist with types and defaults (`has_column`, `col_default_is`), the constraints by name
  (`booking_stripe_transfer_id_key`, `booking_transfer_status_check`, `booking_transfer_id_check`,
  `booking_transfer_amount_check`), the index `booking_transfer_due_idx`.
- `claim_due_transfers` as service role returns only: confirmed + paid + `end_date <=` local today.
  Excluded: a hold, an expired and a cancelled booking; a confirmed booking whose payment is
  `refund_pending` or `refunded`; a confirmed booking without a payment (the seed shape); one whose
  `end_date` is tomorrow in its property's time zone.
- Time zone: a property in `Pacific/Kiritimati` (UTC+14) with `end_date = (now() at time zone
'Pacific/Kiritimati')::date` is claimed, while an otherwise equal booking in
  `Pacific/Pago_Pago` (UTC-11) with `end_date = (now() at time zone 'Pacific/Kiritimati')::date` is
  claimed only when that date is <= its own local today (assert with the computed expectation, so
  the test is right at any hour).
- The claimed row is `pending` with `transfer_amount_cents = total_cents - platform_fee_cents` and a
  `transfer_claimed_at`; a second claim in the same transaction returns nothing; after
  `update ... set transfer_claimed_at = now() - interval '61 minutes'` (as postgres) it is re-claimed,
  and at 59 minutes it is not.
- `only_tenant` limits the claim to one tenant; `batch_size` 0 raises 22023 and the limit is honoured.
- Returned `transfers_active` and `stripe_account_id` reflect the tenant.
- `record_transfer`: records once (status, id, `transferred_at`, one `booking_event` `transferred`
  with `amount_cents` and `transfer_id`); same id again returns `already_recorded` and writes no
  second event; a different id raises P0001; the same `tr_` id on a second booking raises 23505
  `booking_stripe_transfer_id_key`; on a `none` row raises P0001.
- Moves: direct updates as postgres: `transferred -> none`, `skipped -> pending`, `none -> transferred`,
  `pending -> none` without an error, changing `transfer_amount_cents` to another value, changing a
  recorded `stripe_transfer_id` each raise 23514 (`throws_ok`).
- `release_transfer_claim`: `pending -> none` with the error, queues one `host_payout_blocked` row
  with dedupe key `payout-blocked-<tenant>-<UTC date>`; a second release of another booking of the
  same tenant on the same day queues nothing new; a row that is not `pending` returns false.
- `skip_transfer`: zero amount (a booking with `platform_fee_cents = total_cents`) moves to
  `skipped`; a positive amount raises 23514.
- `note_transfer_error`: sets the error on `pending`, false on `none`.
- `outbox_payout_blocked_email`: owners' emails, `account_ready`, `waiting_count`; service role only.
- Grants: `anon` and `authenticated` cannot execute any of the six functions (`throws_ok` 42501);
  an authenticated member of tenant A cannot update `transfer_status` or `stripe_transfer_id`
  (42501); a member of tenant A reads the transfer columns of A's booking and a member of tenant B
  reads none of A's bookings (`is_empty`).
- `booking_event` `transferred` rows are not visible to tenant B.

### 5. pgTAP: `supabase/tests/booking_transfer_concurrent.test.sql`

Model on `booking_payment_concurrent.test.sql` (dblink connection string, committed fixture through
a `setup` session, cleanup at start and end, `pg_temp` helpers). Fixture: one tenant with a ready
account, three due, paid bookings. Session `a`: `begin; select ... from claim_due_transfers(2,
'<tenant>')` and keep the transaction open (rows locked). Session `b`: `claim_due_transfers(50,
'<tenant>')` returns only the third booking (skip locked, never a booking `a` holds). Commit `a`;
a third call returns nothing. Assert the union of returned ids has 3 distinct ids and no duplicate.

### 6. Agent: `src/bookings/booking-transfers.ts`

- Types: `DueTransfer` (the claim row, camel-cased or snake as the RPC returns; follow
  `stripe-booking-event.ts`), `TransferOutcome = "transferred" | "already_transferred" |
"found_existing" | "account_not_ready" | "skipped_zero" | "failed"`.
- `transferBooking(row, deps)`: pure orchestration with injected deps:
  1. `!row.transfers_active || !row.stripe_account_id`: `release(row.booking_id, "The host has not finished Stripe setup.")` -> `account_not_ready`.
  2. `row.amount_cents === 0`: `skip(row.booking_id, "Nothing to pay out.")` -> `skipped_zero`.
  3. `listByGroup(row.booking_id)`: a transfer with `destination === row.stripe_account_id`, not
     fully reversed, and `amount === row.amount_cents`: `record(row.booking_id, transfer.id)` ->
     `found_existing`. A transfer in the group to another destination or with another amount:
     throw `NonRetriableError("[transfers] transfer group mismatch")` (log booking id and transfer
     id only), never create.
  4. Charge: `row.stripe_charge_id ?? await latestChargeId(row.stripe_payment_intent_id)`; none:
     throw (retry).
  5. `create({ amount: row.amount_cents, currency: row.currency.toLowerCase(), destination:
row.stripe_account_id, transfer_group: row.booking_id, source_transaction: chargeId,
metadata: { booking_id, tenant_id } }, { idempotencyKey: \`booking-transfer-${row.booking_id}\` })`.
  6. `record(row.booking_id, transfer.id)`; `already_recorded` -> `already_transferred`.
  - The amount comes only from the claimed row; no arithmetic on money in JavaScript.
- `runBookingTransfers({ claim, runOne, noteError, log })`: claim, then for each row
  `try { outcome = await runOne(row) } catch (error) { await noteError(row.booking_id, message); outcome = "failed" }`,
  count outcomes, `log("[transfers] run", counts)`; return counts. Logs carry counts and booking ids
  only, never `stripe_account_id`, charge ids or error bodies with account details (use
  `error.message` from Stripe's error type only if it carries no account details; otherwise a fixed
  text plus the Stripe error `code`).
- RPC wrappers (`claimDueTransfersRpc`, `recordTransferRpc`, `releaseTransferClaimRpc`,
  `skipTransferRpc`, `noteTransferErrorRpc`) go in `src/bookings/booking-db.ts` next to the M4.5
  wrappers, taking a `SupabaseClient` (the cron passes `createAdminClient()`), each throwing on error
  with `[transfers] <fn> failed: <message>` and validating return shapes like the existing wrappers
  there (outcome allow-lists).
- Split the Stripe side like `booking-refund.ts`: a `TransferStripe` interface (`listByGroup`,
  `create`) with a `liveTransferStripe()` factory, and `createOrReuseTransfer(stripe, row, chargeId)`
  holding steps 3 to 5 below; it references the `createOrReuseRefund` LANDMINE instead of restating
  it.
  `recordTransferRpc` maps a 23505 whose message names `booking_stripe_transfer_id_key` to a
  `NonRetriableError` (one transfer must never be recorded on two bookings; a human looks).
- Stripe calls through `agentStripe()` only: `listTransfersByGroup(group)` =
  `agentStripe().transfers.list({ transfer_group: group, limit: 10 })`, `createTransfer`, and reuse
  `retrieveLatestChargeId` from `@/bookings/stripe-booking-event`.
- `bookingTransfersFunction = inngest.createFunction({ id: "booking-transfers", triggers: [{ cron: "17 * * * *" }], concurrency: { limit: 1 }, retries: 3, onFailure: <log only> }, async ({ step }) => runBookingTransfers({ claim: () => step.run("claim", () => claimDueTransfersRpc(50)), runOne: (row) => step.run(\`transfer-${row.booking_id}\`, () => transferBooking(row, liveDeps)), noteError: (id, msg) => step.run(\`transfer-error-${id}\`, () => noteTransferErrorRpc(id, msg)) }))`.
  - LANDMINE comment (once, here): a `step.run` that exhausts its retries throws into the handler,
    so the catch keeps the batch going; the row stays `pending` and is re-claimed after 1 hour.
    Verify this against the installed Inngest v4 behaviour (`inngest:inngest-steps` skill) before
    relying on it; if a failed step cannot be caught, fall back to the issue's `onFailure` design.
  - LANDMINE comment: list before create and the idempotency key are both needed (Stripe keeps keys
    24 hours; the list covers later days, the key covers a create whose response was lost).
- Register `bookingTransfersFunction` in `src/app/api/inngest/route.ts`.

### 7. Agent: `host_payout_blocked` email

- `src/outbox/outbox-db.ts`: add `"host_payout_blocked"` to `OutboxKind`; add
  `payoutBlockedEmailContext(tenantId)` calling `outbox_payout_blocked_email`.
- `src/outbox/emails.ts`: `HostPayoutBlockedContext` and `hostPayoutBlockedEmail(ctx, webAppUrl)`:
  subject "Finish your Stripe setup to receive payouts", body: `<tenant> has <n> payout(s) waiting
because Stripe setup is not finished. ... Payouts are sent automatically once setup is done.`,
  link `<web>/dashboard/payouts`, label "Open payouts". No Stripe id.
- `src/outbox/process-outbox.ts`: `planHostPayoutBlocked` (payload `tenant_id`; no row:
  `skip: "tenant_gone"`; `accountReady`: `skip: "account_ready"`; no recipients:
  `skip: "no_recipients"`); add the `case`. Wire the new context into `OutboxDeps` and
  `outbox-worker.ts`.

### 8. Agent unit tests: `tests/bookings/booking-transfers.unit.test.ts`

Fakes for every dep; no Stripe, no network. Cases:

- list-before-create: `listByGroup` is called before `create`; an existing transfer to the same
  destination and amount is recorded and `create` is never called.
- an existing transfer to another destination (or amount) throws `NonRetriableError`, no create, no
  record.
- create arguments: `amount` is exactly the row's `amount_cents` (pass a row whose `amount_cents`
  differs from any total; assert no other value is used), `currency` lowercased,
  `destination`, `transfer_group = booking_id`, `source_transaction = stripe_charge_id`, metadata,
  idempotency key `booking-transfer-<booking_id>`.
- null `stripe_charge_id`: the latest charge of the intent is used; none: throws.
- not-ready host (`transfers_active` false; `stripe_account_id` null): `release` with the plain
  text, no Stripe call.
- zero amount: `skip`, no Stripe call.
- retries: a `create` that throws once and succeeds on the second call (with a memoizing fake step,
  `tests/tenant-agent/memoizing-step.ts`) results in exactly one recorded transfer and both calls use
  the same idempotency key; a step that always throws ends in `noteError` and outcome `failed`, and
  the next row still runs.
- `record` returning `already_recorded` gives `already_transferred`.
- logs: counts per outcome; no `acct_` or `ch_` string appears in any logged field.
- `recordTransferRpc` maps a 23505 `booking_stripe_transfer_id_key` to `NonRetriableError`.
- Extend `tests/outbox/emails.unit.test.ts`, `process-outbox.unit.test.ts` and
  `outbox-db.unit.test.ts` for `host_payout_blocked` (email text has no em-dash and no Stripe id;
  skips for `account_ready`, `tenant_gone`, `no_recipients`).

### 9. Agent integration test: `tests/bookings/booking-transfers.integration.test.ts`

Model on `stripe-booking-event.integration.test.ts` (skip rules, `createFixtureTenant`,
`deleteFixture`, random ids per run). Fixture tenant with `stripe_account_id = acct_it_<run>` and
`stripe_account_transfers_active = true` (set with the admin client); a guest; a confirmed booking
ending today in the property's time zone (and starting yesterday or earlier) with a `paid` payment
(`stripe_charge_id = ch_it_<run>`); a second tenant-less-ready case (another fixture or the same
tenant toggled) for the release path. A mocked Stripe (in-memory transfers keyed by
`transfer_group`, honouring the idempotency key). Always call the claim with
`only_tenant = fixture.tenantId`. Cases:

- one run transfers once: the row is `transferred` with the mock's `tr_` id and amount
  `total_cents - platform_fee_cents`; one `booking_event` `transferred`.
- a second run claims nothing and creates nothing.
- crash after create: run with a `record` that throws after `create` succeeded; set
  `transfer_claimed_at` back 61 minutes (admin update); the next run finds the transfer by
  `transfer_group`, records it, and the mock holds exactly one transfer.
- not-ready host: the row goes back to `none` with the error, one `host_payout_blocked` outbox row;
  after making the account ready the next run transfers it.
- a refunded payment is never claimed.
- `afterAll` deletes the fixtures (and the outbox rows cascade with the tenant).

### 10. Web: Payout column on `/dashboard/bookings`

- `src/lib/booking-lists.ts`: extend the booking select with `transfer_status, transfer_amount_cents,
transferred_at, transfer_last_error` and `payment!payment_booking_fkey(status)` (accept an object
  or a one-element array); extend `HostBookingRow` with `transfer_status`, `transfer_amount_cents`,
  `transferred_at`, `transfer_last_error`, `payment_status`; parse them (missing transfer fields
  default to `none`/null so an old row shape never drops the booking).
- `payoutText(row): string` (exported, pure):
  - `transferred`: `Sent <formatStayDate(transferred_at date)>, <formatPrice(transfer_amount_cents, currency)>`.
  - payment `refund_pending` or `refunded`: `Not paid out (refunded)`.
  - booking `cancelled` (paid or not): `Not paid out`.
  - `skipped`: `Nothing to pay out`.
  - confirmed, `none` with a `transfer_last_error`: `Waiting for your Stripe setup`.
  - confirmed, `none` or `pending` otherwise: `After check-out`.
  - hold or expired: empty string.
  - Format `transferred_at` as a calendar date in UTC through an `Intl.DateTimeFormat` like
    `formatStayDate` (no money math, no float).
- `src/app/dashboard/bookings/page.tsx`: add `<th scope="col">Payout</th>` and
  `<td>{payoutText(booking)}</td>` after Status.
- Tests: `booking-lists.unit.test.ts` (every `payoutText` branch, parser with and without payment
  embed), `page.unit.test.ts` (the Payout header and a "Sent" cell render).

### 11. Web: recent transfers on `/dashboard/payouts`

- `src/lib/payout-transfers.ts`: `RecentTransferRow { booking_id, unit_name, start_date, end_date,
transfer_amount_cents, currency, transferred_at }`, `parseRecentTransfers(data)`, and
  `loadRecentTransfers(supabase, tenantId)`: `from("booking").select("id, start_date, end_date,
transfer_amount_cents, currency, transferred_at, property_unit!booking_unit_fkey(name)")
.eq("tenant_id", tenantId).eq("transfer_status", "transferred").order("transferred_at",
{ ascending: false }).limit(20)`. The `tenant_id` filter is deliberate: RLS returns every tenant
  the user is a member of, and this page shows the owner's one tenant (`loadPayoutsTenant`); say so
  in a one-line comment. Return `LoadResult`.
- `src/app/dashboard/payouts/recent-transfers.tsx`: a server-renderable component: heading
  "Recent payouts", the note "Stripe sends the money to your bank on its own schedule.", and either
  "No payouts yet." or a table (Booking: unit name and stay dates; Amount; Sent).
- `src/app/dashboard/payouts/page.tsx`: load after the status; a load failure goes through
  `failOnDbError`; render `<RecentTransfers rows={...} />` below `PayoutsStatus`.
- Tests: `payout-transfers.unit.test.ts` (parser drops malformed rows; loader calls the right
  filters with `fakeSupabase`), `recent-transfers.dom.test.tsx` (`afterEach(cleanup)`, mock
  `next/navigation`; empty state; a row with the amount and the note).

### 12. Browser review (no E2E suite in this project)

The profile says E2E: none; the review phase reviews `apps/web` from the diff, plan and test output.
If a reviewer does open the app, the paths are `/dashboard/bookings` (the Payout column, with
"After check-out", "Sent <date>, <amount>", "Waiting for your Stripe setup", "Not paid out
(refunded)") and `/dashboard/payouts` (the "Recent payouts" list and the note), at a desktop
viewport (1280 wide) and a phone viewport (390 wide, the table must stay readable or scroll). No
`e2e/*.md` journey is added: the logic is covered deterministically by the unit and DOM tests above.
`apps/guest-communication-agent` is a webhook service with no browser surface.

### 13. Agent docs

- New `apps/guest-communication-agent/app_docs/booking-transfers.md`: the job (hourly at :17,
  concurrency 1), the claim (who is due, local today, 1 hour re-claim, `only_tenant`), the four
  layers of idempotency, outcomes and logs, the not-ready path and its email, the deviations listed
  in the Solution Statement, and manual steps in test mode: insert (as postgres in local Studio or
  `psql`) a confirmed booking ending today with a `paid` payment whose `stripe_charge_id` is a real
  test-mode charge (`stripe` CLI in test mode: `stripe payment_intents create --amount ... --confirm
--payment-method pm_card_bypassPending`), a tenant with a test Express account; run the
  `booking-transfers` function from the Inngest dev UI (`http://localhost:8288`, started by the human,
  never by ADW); see one transfer with `transfer_group = <booking_id>` in the Stripe test dashboard.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: the new kind.
- `apps/guest-communication-agent/ENGINEERING.md`: add the new Inngest function where the others
  are listed (only if such a list exists).

### 14. Database, web and design docs

- `supabase/app_docs/booking-schema.md`: the transfer columns, constraints, index, the move trigger
  and the six functions, the grant of `private.unit_local_today` to service_role.
- `apps/web/app_docs/host-payouts-connect.md`: the Payout column texts and the recent payouts list.
- `docs/design/multi-tenant.md` D5: replace the "Daily payout job" block with the hourly job,
  list by `transfer_group` before create, idempotency key `booking-transfer-<booking_id>`,
  `source_transaction`, the claim and re-claim, and the confirmed Stripe fund holding limit (task 1).
- `docs/conditional-docs.md`: a new entry for `booking-transfers.md` at the end of the
  `apps/guest-communication-agent` section; update the conditions of `booking-schema.md`,
  `host-payouts-connect.md` and `outbox-email-notifications.md` entries if they do not already
  cover transfers (two or three "when to read" lines each).
- `.adw/project.md`: no change (no new workspace, port or command).

### 15. Run the Validation Commands

Run every command below; fix any failure without weakening a rule, type, policy or test. Run
`yarn check:em-dash` last.

## Testing Strategy

### Unit Tests

- Agent: `tests/bookings/booking-transfers.unit.test.ts` (every branch of `transferBooking`, the
  batch runner's error handling and counts, the RPC wrappers' error mapping), outbox email, plan and
  context tests for `host_payout_blocked`.
- Web: `booking-lists.unit.test.ts` (`payoutText`, parser), `bookings/page.unit.test.ts` (column),
  `payout-transfers.unit.test.ts` (parser, loader filters), `recent-transfers.dom.test.tsx`.

### Test Coverage

- `supabase/tests/booking_transfer.test.sql` (pgTAP): catches a refunded, cancelled, unpaid or not yet
  checked-out (in the property's time zone) booking being claimed; a missing or wrong UNIQUE
  `booking_stripe_transfer_id_key`; `record_transfer` writing twice or accepting a second id; a
  backward status move; more than one payout-blocked email per tenant and day; non-service-role
  callers; cross-tenant reads. Fails without the migration (functions and columns do not exist).
- `supabase/tests/booking_transfer_concurrent.test.sql` (pgTAP + dblink): catches two concurrent
  claims returning the same booking (a missing `skip locked` or a non-atomic claim).
- `apps/guest-communication-agent/tests/bookings/booking-transfers.unit.test.ts` (Vitest unit):
  catches a create without a prior list, a wrong idempotency key, an amount not taken from the row,
  a Stripe call for a not-ready host or a zero amount, a batch that stops at the first failure.
- `apps/guest-communication-agent/tests/bookings/booking-transfers.integration.test.ts` (Vitest
  integration, local stack, mocked Stripe): catches a double transfer after a crash between create
  and record, and the job and SQL disagreeing on names or shapes.
- Outbox unit tests: catch the new kind failing as `unknown outbox kind`.
- `apps/web` unit and DOM tests: catch a missing or wrong Payout text and a missing transfers list.

### Edge Cases

- Property whose local date is ahead of UTC (`Pacific/Kiritimati`) and behind it (`Pacific/Pago_Pago`).
- Check-out today vs tomorrow (half-open `[)`: `end_date` is the check-out day, due on that day).
- Booking cancelled after the claim but before the transfer (row stays `pending`, never re-claimed).
  A claimed booking's payment cannot become `refund_pending` in M4.5 (only `open` or `expired`
  payments move there), so a refund and a transfer of the same booking cannot race today; state
  this in `booking-transfers.md`.
- A late payment that re-confirms an expired booking (`reconfirmed`, M4.5): due like any confirmed,
  paid booking once its check-out day comes.
- `platform_fee_cents = total_cents` (zero amount, skipped).
- `stripe_charge_id` null on the payment.
- Stripe transfer in the group to another account or with another amount (never create, alert).
- Same `tr_` id recorded on two bookings (23505).
- Host account becomes ready after a release: transferred on the next hourly run.
- Two releases for one tenant on one UTC day: one email.
- Claim batch larger than `batch_size`: the rest is claimed next hour.

## Acceptance Criteria

- A confirmed, paid booking whose check-out day has come in its property's time zone is claimed
  within an hour and transferred once with `transfer_group = <booking_id>`, `destination` = the
  tenant's account, `amount = total_cents - platform_fee_cents`, `source_transaction` = the charge.
- Running the job twice, two runs at once, or a crash between the Stripe call and the database write
  leave exactly one transfer (pgTAP concurrent test, integration crash test).
- A refunded or cancelled booking is never claimed. A host without a ready account gets at most one
  `host_payout_blocked` email per UTC day and the booking is transferred after setup.
- UNIQUE `booking_stripe_transfer_id_key` exists in the database; `transfer_status` never moves
  backwards; only the service role can call the functions or write the columns.
- `/dashboard/bookings` shows the Payout column; `/dashboard/payouts` lists the last 20 transfers
  with the note "Stripe sends the money to your bank on its own schedule."
- No live Stripe key is accepted (all Stripe calls through `agentStripe()`); no secret or account
  detail is logged; no em-dash in any file.
- Typecheck, lint, format, knip, unit, integration, build and pgTAP all pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of both apps.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint of both apps.
- `yarn prettier --check .` - formatting of every changed file, SQL docs and the spec included.
- `yarn knip` - no unused export or file (the new RPC wrappers and components are all used).
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit, DOM and integration tests (integration runs against the local Supabase started below; start it first so they do not skip).
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps build.
- `yarn supabase start` - local stack (idempotent), needed for pgTAP and the integration tests.
- `yarn supabase db reset` - applies every migration, the new one included, and the seed, on the local database only.
- `yarn supabase test db` - every pgTAP file, `booking_transfer.test.sql` and `booking_transfer_concurrent.test.sql` included.
- `yarn check:em-dash` - no em-dash (U+2014) in any tracked file, this spec included.

Order when running: `yarn supabase start` and `yarn supabase db reset` first, then the list above,
then `yarn supabase test db`. Leave the local stack running.

## Notes

- No new dependency: `stripe` (^23) and `inngest` (^4.15) are already in the agent app.
- No paid eval runs: the agent's prompt and tools do not change.
- Stripe test mode only: every client is `agentStripe()` (refuses keys not starting with `sk_test_`
  or `rk_test_`); tests never call Stripe.
- M4.5 (issue #164, merged into develop and into this branch) refunds only expired or cancelled
  bookings, which are never claimed. Follow-up for any future refund of a confirmed booking (a host
  or guest cancellation): a refund after a transfer needs a transfer reversal
  (`transfers.createReversal`) before or with the refund; a booking refunded while `pending` stays
  `pending` and is never paid out. Record this in `booking-transfers.md`.
- The fund holding limit must be confirmed from Stripe's docs in task 1 and written into D5; do not
  write a number from memory.
- Commits: `feat(db): ...` for the migration and pgTAP, `feat(guest-communication-agent): ...`,
  `feat(web): ...`, and no scope for `docs/` and `specs/`. No `Co-Authored-By` lines (repo rule).
- Never run `yarn dev`, `yarn dev:inngest` or any dev server; the Inngest dev UI step in the docs is
  for a human.
