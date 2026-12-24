# Feature: M4.5 Hold expiry sweeper and the two lanes (late payment, refund as compensation)

## Metadata

issue_number: `164`
adw_id: `6ee6091c`
issue_json: `{"number":164,"title":"M4.5 Hold expiry sweeper and the two lanes (late payment, refund as compensation)"}` (full body: GitHub issue #164, including the section "Added by the owner's review of PR #198 (M4.4), 2026-12-18 (must do)")

## Feature Description

Unpaid holds must free their nights within about a minute of `hold_expires_at`, and a guest's
payment must never be lost or kept without a booking. Two lanes can disagree about one booking:

- the expiry lane: Stripe's `checkout.session.expired` webhook (Lane A) or our new every-minute
  sweeper (Lane B), and
- the payment lane: `checkout.session.completed`, which can arrive late (Lane C).

This slice makes them agree:

- The webhook route now also forwards `checkout.session.expired` (mode `payment`, with
  `metadata.booking_id`) to the agent, which releases the hold through
  `public.release_booking_hold_system`.
- A new agent Inngest cron `booking-hold-sweeper` (every minute, concurrency 1) claims due holds
  and asks Stripe about each Checkout session before it releases anything: a paid session is
  confirmed, an open one is expired first, an expired one is released.
- `private.confirm_booking_payment` replaces its `payment_after_expiry` branch: a payment for an
  expired booking re-confirms it when the nights are still free (the exclusion constraint decides,
  plus a `blocked_date` check), otherwise the payment becomes `refund_pending` and the guest is
  refunded in full through a new `booking-refund` Inngest function and told by a new outbox email
  `guest_booking_refunded`.
- The owner's four must-do additions from the PR #198 review: existing `payment_after_expiry`
  rows are settled by the sweeper (reconfirm or refund, email in both cases); an amount or
  currency mismatch on a paid session is refunded and flagged for the host; a hold confirmed past
  its time with a `blocked_date` overlap is confirmed with a `conflict` event; and a hold whose
  M4.4 job never recorded the payment is confirmed by the sweeper (it asks Stripe first).

After this slice `BOOKINGS_ENABLED` may be turned on for the pilot tenant in test mode.

## User Story

As a guest booking a unit
I want my unpaid hold to free the nights quickly, and my payment to either become a confirmed
booking or be refunded in full with an explanation
So that I am never charged without a booking and other guests are never blocked by a stale hold.

As a host
I want stale holds to free my calendar within minutes and any payment conflict to be flagged
So that my calendar is accurate and I know when a guest was refunded.

## Problem Statement

- Without a sweeper an unpaid hold blocks the guest calendar and the agent until another hold on
  the same unit happens to expire it inside `create_booking_hold`.
- Releasing a hold by the clock alone is unsafe: a guest may pay a second before the session
  expires while the webhook is delayed; releasing then lets another guest take the nights and the
  first guest's money has no booking.
- M4.4 records such a payment as `payment_after_expiry` (payment `paid`, booking `expired`) and
  does nothing else: no reconfirm, no refund, no email. Rows of that shape may already exist.
- A mismatched session (`unknown_booking` with `payment_failed {reason: mismatch}`) leaves the
  payment `open` while money may have been taken.
- If the M4.4 job's `charge` step fails for good, the booking stays a hold with its payment
  unrecorded; a clock-only release would lose that payment.
- `create_booking_hold` expires stale holds of a unit without asking Stripe and leaves their
  payment `open`, so a paid-but-unrecorded payment can be stranded on an expired booking.

## Solution Statement

One new migration plus agent and web changes:

1. **Database** (new migration, service role only functions, no new table):
   - Extend `stripe_event_outcome_check` with `released`, `already_done`, `reconfirmed`,
     `refund_required`, `already_refunded`; extend `outbox_kind_check` with
     `guest_booking_refunded`.
   - Rewrite `private.confirm_booking_payment` (same signature, `create or replace`) with the
     lock order `property_unit` row, then `booking` row, then `payment` row (the same order as
     `create_booking_hold`, so no cycle). New outcomes: `confirmed`, `already_confirmed`,
     `reconfirmed`, `refund_required`, `already_refunded`. The late branch runs whenever the
     booking is `expired` or `cancelled` and the payment is `paid` (moved by this call or by an
     earlier M4.4 call), which settles legacy `payment_after_expiry` rows with the same code.
   - Factor the session/amount/currency match of `apply_booking_payment_event` into
     `private.apply_booking_payment(...)`, shared by `apply_booking_payment_event` (webhook, with
     `stripe_event`) and the new `public.confirm_booking_from_sweeper(...)` (no `stripe_event`).
     A mismatch on an `open` payment now marks it `refund_pending`, releases a hold, logs
     `payment_failed {mismatch}`, `conflict {reason: payment_mismatch}` (M4.7 alerts the host) and
     `refund_requested`, and returns `refund_required`.
   - New `public.claim_expired_holds`, `public.claim_unsettled_bookings`,
     `public.release_booking_hold_system`, `public.pending_booking_refund`,
     `public.record_booking_refund`, `public.record_booking_refund_failure`,
     `public.outbox_booking_refund_email`.
2. **Agent** (`apps/guest-communication-agent`): the booking event schema becomes a union of
   `checkout.session.completed` and `checkout.session.expired`; the `stripe-booking-event` job
   releases on expired and requests a refund on `refund_required`; new `booking-hold-sweeper`
   cron; new `booking-refund` function (list before create, idempotency key
   `booking-refund-<payment_id>`, record, `onFailure`); new outbox kind and email.
3. **Web** (`apps/web`): the webhook normalizer forwards `checkout.session.expired` of a booking
   session to the same Inngest event name. No service role key, no UI change.

Refunds are run by a dedicated `booking-refund` Inngest function (triggered by
`booking/refund.requested`, id `booking-refund-<booking_id>`) that both the webhook job and the
sweeper send to. This keeps the issue's steps `refund` and `record-refund` and its `onFailure`,
while giving the sweeper (one run for up to 50 bookings) a per-booking `onFailure` it could not
have inline.

## Relevant Files

Use these files to implement the feature:

- `README.md` - repository overview.
- `AGENTS.md` - repository conventions (Yarn only, Conventional Commits, lefthook, docs index).
- `.adw/project.md` - ADW profile: commands, Protected actions (local Supabase only, no dev
  servers, no em-dash, new migrations only).
- `docs/design/multi-tenant.md` - D5 (booking flow, "Additions after review"), D4 (service role
  only in the agent), D6 (outbox). D5 is updated by this slice.
- `docs/conditional-docs.md` - documentation index; new entries are appended.
- `supabase/app_docs/booking-schema.md` - booking, payment, booking_event, the M4.4 functions;
  updated with the expiry and refund functions and the reconfirm rule.
- `apps/web/app_docs/guest-booking.md` - the guest booking flow, Stripe CLI manual steps;
  updated with the two lanes.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - the outbox kinds and
  email context functions; gains `guest_booking_refunded`.
- `apps/guest-communication-agent/AGENTS.md` and `ENGINEERING.md` - agent conventions (comments
  only for landmines, named functions inside wrappers, integration test rules).
- `supabase/migrations/20261218003505_booking_ical_export.sql` - `booking` (status moves allow
  `expired -> confirmed`), `booking_no_overlap`, `booking_hold_expires_idx`, `booking_event`
  types (`conflict`, `refund_requested`, `refunded`, `payment_failed` already exist).
- `supabase/migrations/20261218020029_booking_hold_checkout.sql` - `payment` (status
  `refund_pending`, `refunded`, `payment_stripe_refund_id_key` already exist),
  `create_booking_hold` (lock order unit then bookings, stale hold expiry),
  `sync_blocked_dates` (feed then unit lock), `release_booking_hold`.
- `supabase/migrations/20261218025442_booking_payment_confirm.sql` - `private.confirm_booking_payment`,
  `apply_booking_payment_event`, `outbox_booking_email`, outcome and outbox checks to extend.
- `supabase/migrations/20261218033310_booking_no_service_role_delete.sql` - bookings are never
  deleted by the service role (tests clean up by deleting the tenant).
- `supabase/tests/booking_payment.test.sql` - asserts `payment_after_expiry`; must be updated to
  the new outcomes (the behaviour changes by design).
- `supabase/tests/booking_payment_concurrent.test.sql`, `supabase/tests/booking_hold_concurrent.test.sql`,
  `supabase/tests/booking_concurrent.test.sql` - the dblink race pattern (committed fixture via a
  `setup` connection, `pg_temp.wait_for_lock`, cleanup at start and end).
- `supabase/tests/00000-test-helpers.sql` - `tests.seed_two_tenants`, `tests.create_user`.
- `apps/guest-communication-agent/src/bookings/events.ts` - the event schema to widen to a union.
- `apps/guest-communication-agent/src/bookings/stripe-booking-event.ts` - the M4.4 job; gains the
  expired branch and the refund request.
- `apps/guest-communication-agent/src/stripe/client.ts` - `agentStripe()` test-key guard; every
  Stripe call goes through it.
- `apps/guest-communication-agent/src/tenant-agent/reservation-sweeper.ts`,
  `src/ical/ical-scheduler.ts` - cron function patterns (`triggers: [{ cron: "* * * * *" }]`).
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - `onFailure` pattern.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts` - register the new functions.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts` - `OutboxKind`, context loaders
  (`bookingContext` via `outbox_booking_email`).
- `apps/guest-communication-agent/src/outbox/process-outbox.ts` - `planFor` switch and `OutboxDeps`.
- `apps/guest-communication-agent/src/outbox/emails.ts` - email builders, `formatPrice`,
  `stayDate`, `htmlPage`.
- `apps/guest-communication-agent/src/outbox/outbox-worker.ts` - wires `OutboxDeps`.
- `apps/guest-communication-agent/tests/bookings/stripe-booking-event.unit.test.ts` and
  `.integration.test.ts` - existing tests to extend (they assert `payment_after_expiry`).
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`,
  `process-outbox.unit.test.ts`, `outbox-db.unit.test.ts` - outbox tests to extend.
- `apps/guest-communication-agent/tests/outbox/local-service-stack.ts`,
  `tests/tenant-agent/fixture-tenant.ts`, `tests/tenant-agent/local-stack.ts` - integration
  helpers.
- `apps/web/src/lib/stripe-webhook.ts` and `stripe-webhook.unit.test.ts` - the normalizer
  (`normalizeBookingPaymentEvent`) and its test "ignores an expired booking checkout", which now
  changes.
- `apps/web/src/lib/booking-events.ts` - the web side of the event contract (LANDMINE: change
  with the agent's `events.ts`).
- `apps/web/src/lib/booking-checkout.ts` - Checkout session metadata (`booking_id`,
  `tenant_id`), `payment_intent_data.metadata.booking_id`, `expires_at`.
- `apps/web/src/app/stay/[unitId]` - the public unit page the refund email links to
  (`/stay/<unit_id>`).
- `knip.json`, `turbo.json`, `lefthook.yml` - dead code and hook config (new exports must be used).

### New Files

- `supabase/migrations/<timestamp>_booking_hold_expiry_refund.sql` - created with
  `yarn supabase migration new booking_hold_expiry_refund`.
- `supabase/tests/booking_expiry.test.sql` - pgTAP for every new function and the new confirm
  branches.
- `supabase/tests/booking_expiry_concurrent.test.sql` - pgTAP with dblink, the two races.
- `apps/guest-communication-agent/src/bookings/hold-sweeper.ts` - the `booking-hold-sweeper` cron.
- `apps/guest-communication-agent/src/bookings/booking-refund.ts` - the `booking-refund` function
  and the `booking/refund.requested` event.
- `apps/guest-communication-agent/src/bookings/booking-db.ts` - small typed RPC wrappers shared by
  the job, the sweeper and the refund function (optional: keep them in the files above if each is
  used once; knip must stay clean).
- `apps/guest-communication-agent/tests/bookings/hold-sweeper.unit.test.ts`
- `apps/guest-communication-agent/tests/bookings/booking-refund.unit.test.ts`
- `apps/guest-communication-agent/tests/bookings/booking-expiry.integration.test.ts`

## Implementation Plan

### Phase 1: Foundation

The migration: constraint extensions, the rewritten confirm function with the new lock order and
late branch, the factored payment match, and the new claim, release, refund and email-context
functions with their grants. The pgTAP tests prove each function, the reconfirm rule and the two
races. `booking_payment.test.sql` is updated for the changed outcomes.

### Phase 2: Core Implementation

Agent: the event union and the expired branch of `stripe-booking-event`, the
`booking-hold-sweeper` cron, the `booking-refund` function, the outbox kind and refund email,
all with unit tests against fakes (never the Stripe API) and one integration test on the local
stack with a mocked Stripe client.

### Phase 3: Integration

Web: forward `checkout.session.expired` from `/api/stripe/webhook`. Register the new Inngest
functions. Update the docs (D5, booking schema, guest booking with the lanes and Stripe CLI
steps, outbox doc, conditional docs index). Run the full validation.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before coding

- Read `docs/design/multi-tenant.md` D4, D5, D6; `supabase/app_docs/booking-schema.md`;
  `apps/web/app_docs/guest-booking.md`; `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`;
  `apps/guest-communication-agent/AGENTS.md`.
- Confirm the M4.4 migration `20261218025442_booking_payment_confirm.sql` is applied on the base
  branch (it is: PR #198 merged). Never edit it; everything below is a new migration.

### 2. Create the migration

- `yarn supabase migration new booking_hold_expiry_refund`. Header comment in the style of the M4.4
  migration: numbered list of what it does, issue #164, D2, D4, D5, D6, and the lock order:
  `stripe_event` insert, then `property_unit` row, then `booking` row, then `payment` row.
  `create_booking_hold` takes the unit row then booking rows; `sync_blocked_dates` the feed row
  then the unit row; `release_booking_hold_system` takes only the booking row then the payment
  row (no unit lock: releasing never needs one), so no cycle exists.
- **Constraints**:
  - `stripe_event_outcome_check`: keep every existing value (old rows keep
    `payment_after_expiry`) and add `released`, `already_done`, `reconfirmed`,
    `refund_required`, `already_refunded`.
  - `outbox_kind_check`: add `guest_booking_refunded`.
  - Update the `comment on table public.stripe_event` and the comment on `payment.status`.
  - `payment_stripe_refund_id_key` and `outbox_dedupe_key_key` already exist: assert them in
    pgTAP, do not recreate.
- **Indexes** (small partial indexes for the sweeper's second claim):
  - `payment_open_created_idx on public.payment (created_at) where status = 'open'`.
  - `payment_paid_booking_idx` is not needed if the claim starts from
    `booking where status in ('expired', 'cancelled')`; instead add
    `booking_ended_updated_idx on public.booking (updated_at) where status in ('expired', 'cancelled')`
    only if `explain` shows a seq scan on a realistic seed; otherwise skip it and note why in the
    migration comment. Every index gets a `comment on index`.

### 3. `private.confirm_booking_payment` (create or replace, same signature, returns text)

- Read the booking without a lock to get `property_unit_id` (raise `P0002 booking not found` when
  missing). Lock `property_unit` row `for update`, then the booking row `for update` (re-read).
- Read the payment of the booking `for update`.
  - Payment `refund_pending`: return `refund_required` (nothing changes; the refund lane is
    idempotent).
  - Payment `refunded`: return `already_refunded`.
- `update payment set status = 'paid', stripe_payment_intent_id, stripe_charge_id, paid_at
where booking_id = ... and status = 'open'` (unchanged from M4.4; may raise 23505
  `payment_stripe_payment_intent_id_key`).
- Booking `hold`:
  - If `hold_expires_at < now()` and a `blocked_date` of the unit overlaps
    (`b.start_date < k.end_date and b.end_date > k.start_date`, the `'[)'` predicate), confirm
    anyway and also write `booking_event` `conflict` with
    `{reason: 'blocked_date_overlap', late_hold: true}` (owner's addition; M4.7 alerts the host).
  - Otherwise as M4.4: confirm, `paid` event, the two outbox rows, `confirmed`.
- Booking `confirmed`: `already_confirmed`.
- Booking `expired` or `cancelled` with the payment now `paid` (this call or an earlier one, so
  legacy `payment_after_expiry` rows are settled too): call `private.settle_late_payment(booking,
payment)` (below) and return its outcome.
- Booking `expired`/`cancelled` with the payment `expired` or `open` after the update (cannot
  happen with a paid session; defensive): `refund_required` path is not taken; raise `P0001
payment_not_paid` so the caller retries rather than silently dropping money.
- `private.settle_late_payment(p_booking public.booking, p_payment_id uuid, p_payment_intent_id text)`
  returns text, security invoker, execute revoked from everyone (internal):
  - `cancelled` booking: refund lane.
  - `blocked_date` overlap with the `'[)'` predicate: refund lane with conflict reason
    `blocked_date_overlap`.
  - Otherwise `begin update booking set status = 'confirmed', confirmed_at = now(),
hold_expires_at = null where id = ... and status = 'expired'; exception when
exclusion_violation then <refund lane with reason 'nights_taken'> end`. No pre-check query:
    the exclusion constraint decides. Success: `booking_event` `paid` with
    `{payment_intent_id, amount_cents, currency, late: true}`, the two confirmation outbox rows
    (same dedupe keys `booking-confirmed-<id>`, `booking-host-new-<id>`, `on conflict do nothing`),
    return `reconfirmed`.
  - Refund lane: `update payment set status = 'refund_pending' where id = ... and status =
'paid'`; when a row changed write `booking_event` `conflict` `{reason}` then
    `refund_requested` `{payment_intent_id, amount_cents, currency}`; return `refund_required`.
    No outbox row yet (the email goes out after Stripe accepts the refund). Nothing else changes:
    the booking stays `expired`/`cancelled`.
- Comment on the function listing every outcome. Grants unchanged (service role only).

### 4. Shared payment match, webhook function and sweeper confirm

- `private.apply_booking_payment(p_checkout_session_id text, p_booking_id uuid,
p_payment_intent_id text, p_charge_id text, p_amount_total bigint, p_currency text)` returns
  text, security invoker, internal (revoke from public, anon, authenticated; grant execute to
  service_role so the invoker functions below may call it, as M4.4 did for
  `confirm_booking_payment`):
  - No payment with the session: `unknown_booking`.
  - Booking id, amount or currency differ: lock the payment's booking row (`for update`), then
    the payment row. Always write `payment_failed {reason: mismatch, checkout_session_id}` (as
    M4.4). If the payment is `open`: set it `refund_pending` with
    `stripe_payment_intent_id = p_payment_intent_id`, write `conflict {reason: 'payment_mismatch'}`
    and `refund_requested`; if the booking is `hold`, move it to `expired` with
    `expired {reason: 'payment_mismatch'}`; return `refund_required`. Payment not `open`: return
    `unknown_booking` (logged only).
  - Match: `private.confirm_booking_payment(...)`.
- `create or replace function public.apply_booking_payment_event(...)` with the same signature and
  return type: null checks and `stripe_event` insert as today, then
  `private.apply_booking_payment(...)`, then store the outcome. Update its comment.
- `public.confirm_booking_from_sweeper(booking_id uuid, checkout_session_id text,
payment_intent_id text, charge_id text, amount_total bigint, currency text)` returns text,
  security invoker, service role only: 22004 on any null but `charge_id`; the booking's payment
  must have that session (else `unknown_booking`); then `private.apply_booking_payment(...)`. It
  takes amount and currency (beyond the issue's three arguments) so the sweeper applies the same
  mismatch rule as the webhook. No `stripe_event` row.

### 5. Claim and release functions

- `public.claim_expired_holds(batch_size integer default 50)` returns
  `table (booking_id uuid, checkout_session_id text)`, security invoker, service role only:
  `select k.id, p.stripe_checkout_session_id from booking k left join payment p on p.booking_id
= k.id where k.status = 'hold' and k.hold_expires_at < now() order by k.hold_expires_at limit
least(greatest(coalesce(batch_size, 50), 1), 200) for update of k skip locked`. Changes no row.
- `public.claim_unsettled_bookings(batch_size integer default 50)` returns the same columns plus
  `payment_status text`: bookings with `status in ('expired', 'cancelled')` whose payment is
  `open` (expired by `create_booking_hold` without asking Stripe, or a charge step that failed for
  good) or `paid` (legacy `payment_after_expiry`). Ordered by `k.updated_at`, same clamp,
  `for update of k skip locked`. Changes no row.
- `public.release_booking_hold_system(booking_id uuid, reason text, event_id text default null,
checkout_session_id text default null)` returns text, security invoker, service role only:
  - `reason` must be one of `session_expired`, `sweeper`, `checkout_never_created` (22023
    otherwise).
  - With `event_id`: insert `stripe_event (event_id, 'checkout.session.expired',
checkout_session_id)`; conflict means `duplicate` (return, store nothing).
  - With `checkout_session_id`: the booking's payment must have it, else outcome
    `unknown_booking`.
  - Lock the booking row; `update booking set status = 'expired' where id = ... and status =
'hold'`. Row changed: `booking_event` `expired {reason}`, outcome `released`. Zero rows:
    `already_done`.
  - When the booking is now `expired` or `cancelled`: `update payment set status = 'expired'
where booking_id = ... and status = 'open'` (also settles an open payment left by
    `create_booking_hold`'s stale expiry once Stripe said the session expired).
  - With `event_id`, store `processed_at` and the outcome on the `stripe_event` row.
  - Comment: only call after Stripe said the session is expired or never existed; the sweeper
    and the webhook job are the only callers.

### 6. Refund functions and the refund email context

- `public.pending_booking_refund(booking_id uuid)` returns
  `table (payment_id uuid, payment_intent_id text)`: the booking's payment when it is
  `refund_pending` and has a payment intent; no row otherwise. Service role only.
- `public.record_booking_refund(payment_id uuid, refund_id text)` returns text: 22004 on nulls,
  22023 unless `refund_id ~ '^re_'`. `update payment set status = 'refunded', stripe_refund_id =
refund_id, refunded_at = now() where id = ... and status = 'refund_pending'`; row changed:
  `booking_event` `refunded {refund_id, amount_cents, currency}`, outbox `guest_booking_refunded`
  `{booking_id}` with dedupe key `booking-refunded-<booking_id>` (`on conflict on constraint
outbox_dedupe_key_key do nothing`), return `refunded`; zero rows: `already_refunded`. A refund
  id already on another payment raises 23505 `payment_stripe_refund_id_key` (never caught).
- `public.record_booking_refund_failure(booking_id uuid)` returns boolean: when the booking's
  payment is still `refund_pending`, write `booking_event` `payment_failed {reason:
'refund_failed'}` and return true; else false. Service role only.
- `public.outbox_booking_refund_email(booking_id uuid)` returns one row: `payment_status`,
  `guest_email`, `guest_name`, `unit_name`, `start_date`, `end_date`, `amount_cents` (from
  `payment.amount_cents`), `currency`, `stay_path` (`'/stay/' || k.property_unit_id`). Security
  definer (reads `auth.users`), service role only, never a Stripe id.
- Every function: `set search_path = ''`, `revoke all ... from public, anon, authenticated`,
  `grant execute ... to service_role`, a `comment on function` naming issue #164.

### 7. pgTAP `supabase/tests/booking_expiry.test.sql`

Model on `booking_payment.test.sql` (`tests.seed_two_tenants()`, `tests.local_day`, fixture
bookings and payments inserted directly, `set_config('role', 'service_role', true)` around calls).
Cover:

- `claim_expired_holds`: returns only holds with `hold_expires_at < now()` (not a live hold, not a
  confirmed or expired booking), ordered by `hold_expires_at`, `checkout_session_id` null without
  a payment, `batch_size` 1 returns one row, 0 is clamped to 1, 500 to 200 (assert with a count
  over `generate_series` holds only if cheap; otherwise assert the clamp on a small fixture by
  `batch_size => 1`), changes no row. `skip locked` is proven in the concurrent file.
- `claim_unsettled_bookings`: returns an expired booking with an `open` payment and one with a
  `paid` payment; not a confirmed booking, not `refund_pending`/`refunded`/`expired` payments.
- `release_booking_hold_system`: hold released with `expired {reason}` for each of the three
  reasons; payment `open -> expired`; a second call is `already_done` with no second event;
  confirmed booking is `already_done` and untouched; with `event_id` a redelivery is
  `duplicate`; the outcome is stored on `stripe_event`; a wrong `checkout_session_id` is
  `unknown_booking`; an unknown reason raises 22023; an expired booking with an `open` payment
  gets the payment expired and `already_done`.
- Late payment, nights free: `apply_booking_payment_event` on an expired booking returns
  `reconfirmed`, booking `confirmed`, `confirmed_at` set, payment `paid`, one `paid {late: true}`
  event, exactly the two outbox rows; a second event is `already_confirmed`.
- Late payment, nights taken (another guest's hold inserted over the same nights after expiry):
  `refund_required`, booking still `expired`, the other booking untouched, payment
  `refund_pending`, events `conflict {reason: nights_taken}` then `refund_requested`, no outbox
  row; a second event returns `refund_required` and writes nothing new.
- A `blocked_date` overlap on an expired booking: `refund_required` with
  `conflict {reason: blocked_date_overlap}`; a `blocked_date` that only touches the check-out day
  (`start_date = end_date` of the booking) does not count (`'[)'`).
- A cancelled booking with a paid session: `refund_required`.
- Legacy row (payment `paid`, booking `expired`, inserted directly as M4.4 left it):
  `confirm_booking_from_sweeper` reconfirms it with the two outbox rows; a second legacy row with
  taken nights becomes `refund_required`.
- A hold past `hold_expires_at` with a `blocked_date` overlap: `confirmed` plus one `conflict
{reason: blocked_date_overlap, late_hold: true}` event; without overlap no conflict event.
- Mismatch on an `open` payment: `refund_required`, payment `refund_pending` with the intent id,
  the hold `expired {reason: payment_mismatch}`, events `payment_failed`, `conflict`,
  `refund_requested`; mismatch on a non-open payment stays `unknown_booking`.
- `confirm_booking_from_sweeper` on a due hold confirms it; the webhook event afterwards is
  `already_confirmed`.
- `pending_booking_refund` returns the row only for `refund_pending`.
- `record_booking_refund`: `refunded`, payment fields set, one `refunded` event, exactly one
  outbox row `booking-refunded-<id>`; a second call is `already_refunded` with still one row and
  one event; a non-`re_` id raises 22023; the same refund id on another payment raises 23505.
- `record_booking_refund_failure`: true and one `payment_failed {reason: refund_failed}` for a
  `refund_pending` payment, false after `refunded`.
- `outbox_booking_refund_email`: the row's fields and `stay_path`, no column holding a Stripe id.
- Grants: `anon` and `authenticated` get 42501 on every new public function (`throws_ok` under
  `set local role`), `has_function_privilege('service_role', ...)` true; `private.settle_late_payment`
  and `private.apply_booking_payment` not executable by `anon`/`authenticated`.
- Constraint presence: `col_is_unique`/constraint existence of `payment_stripe_refund_id_key` and
  `outbox_dedupe_key_key`; the outcome check accepts the new values.

### 8. Update `supabase/tests/booking_payment.test.sql`

- Its `payment_after_expiry` block (b4 expired, b5 cancelled) now asserts the new outcomes: b4
  (nights free) `reconfirmed` with the two outbox rows; b5 `refund_required`; a second event of b4
  is `already_confirmed`. Update the header comment and `plan(n)`. This is a deliberate behaviour
  change named by the issue, not a weakened test.

### 9. pgTAP `supabase/tests/booking_expiry_concurrent.test.sql` (dblink)

Model exactly on `booking_payment_concurrent.test.sql` (committed fixture through `setup`,
cleanup at start and end by deleting the `evt_bkexp_%` stripe_event rows, the tenant and the auth
users; `pg_temp.wait_for_lock`; `dblink_send_query`/`dblink_get_result`).

- (a) Release vs late confirm: session `s1` opens a transaction and calls
  `release_booking_hold_system(b, 'sweeper')` without committing; `s2` sends
  `apply_booking_payment_event` for the same booking and waits on the lock; `s1` commits; `s2`
  returns `reconfirmed`. Then the reverse order: `s1` confirms (holds the lock), `s2` releases and
  gets `already_done`. End state each time: booking `confirmed`, payment `paid`; never a `paid`
  payment on an `expired` booking.
- (b) Reconfirm vs new overlapping hold: `s1` inserts an overlapping hold (as
  `create_booking_hold` would, under the unit lock) without committing; `s2` reconfirms the expired
  booking and waits on the unit lock; `s1` commits; `s2` returns `refund_required`. Reverse: `s1`
  reconfirms and holds the locks; `s2`'s overlapping insert raises `23P01` after `s1` commits.
  Exactly one booking holds the nights each time.
- (c) `claim_expired_holds` with `skip locked`: `s1` claims inside an open transaction; `s2`
  claims at the same time and does not see `s1`'s rows.

### 10. Agent: event contract and the webhook job

- `src/bookings/events.ts`: `bookingStripeEventDataSchema` becomes a `z.discriminatedUnion("type",
[...])` of the existing completed shape and an expired shape `{event_id, type:
"checkout.session.expired", created, checkout_session_id, booking_id}`. Export both member
  types. Add `BOOKING_REFUND_EVENT = "booking/refund.requested"`, `bookingRefundEventId(bookingId)`
  returning `booking-refund-<booking_id>`, and its zod schema `{booking_id: z.guid()}`.
- `src/bookings/stripe-booking-event.ts`:
  - `BookingPaymentOutcome` becomes the new outcome set (`duplicate`, `confirmed`,
    `already_confirmed`, `reconfirmed`, `refund_required`, `already_refunded`,
    `unknown_booking`, plus `released`, `already_done` for the expired branch). Drop
    `payment_after_expiry` from the accepted return values (the database never returns it now).
  - Completed: as today (`charge` step, then `apply` step). Expired: one step `release` calling
    `release_booking_hold_system(booking_id, 'session_expired', event_id, checkout_session_id)`.
  - On `refund_required`: `step.sendEvent("request-refund", { id: bookingRefundEventId(id), name:
BOOKING_REFUND_EVENT, data: { booking_id } })`.
  - Log ids only (`event_id`, `booking_id`, `checkout_session_id`); `warn` for `unknown_booking`
    and `refund_required`.

### 11. Agent: `booking-refund` function (`src/bookings/booking-refund.ts`)

- Pure `refundBooking({ bookingId, findPending, findExistingRefund, createRefund, record, log })`
  with the steps injected, wired by the Inngest function:
  1. `step.run("target")`: `pending_booking_refund(booking_id)`; no row: return
     `nothing_to_refund` (already refunded or never pending).
  2. `step.run("refund")`: `agentStripe().refunds.list({ payment_intent, limit: 100 })`; reuse a
     refund whose `metadata.booking_id` equals the booking id and whose status is not `failed` or
     `canceled`; otherwise `refunds.create({ payment_intent, reason: "requested_by_customer",
metadata: { booking_id } }, { idempotencyKey: "booking-refund-<payment_id>" })`. Return the
     refund id only.
  3. `step.run("record-refund")`: `record_booking_refund(payment_id, refund_id)`.
- `inngest.createFunction({ id: "booking-refund", triggers: [{ event: BOOKING_REFUND_EVENT }],
concurrency: { limit: 1, key: "event.data.booking_id" }, retries: 4, onFailure })`. `onFailure`
  parses `event.data.event.data`, logs `console.error("[bookings] refund failed", { booking_id })`
  and calls `record_booking_refund_failure(booking_id)` in a step. Invalid data:
  `NonRetriableError`.
- Never log the refund object, keys or URLs; ids only.

### 12. Agent: `booking-hold-sweeper` (`src/bookings/hold-sweeper.ts`)

- Pure `settleBooking({ booking, retrieveSession, expireSession, retrieveChargeId, confirm,
release })` returning an outcome, plus `sweepHolds({ claimHolds, claimUnsettled, check,
requestRefunds, log })` returning counts per outcome.
- Per booking (both claim lists, de-duplicated by id), inside `step.run("check-<booking_id>")`:
  - No `checkout_session_id`: `release(id, "checkout_never_created")`.
  - `checkout.sessions.retrieve(id)`:
    - `status === "complete"` and `payment_status === "paid"`: read the charge id from the payment
      intent (`retrieveLatestChargeId`, reused from `stripe-booking-event.ts`), then
      `confirm_booking_from_sweeper(booking_id, session.id, payment_intent, charge_id,
amount_total, currency.toUpperCase())`.
    - `status === "open"`: `checkout.sessions.expire(id)`; on a Stripe error retrieve again and
      take the matching branch once (a second `open` throws so the step retries); then release
      with `sweeper`.
    - `status === "expired"`: `release(id, "sweeper")`.
    - `status === "complete"` with another `payment_status` (async methods; cards only, so not
      expected): leave the booking, log a warning, outcome `skipped`.
  - Any Stripe error throws so Inngest retries the step; the hold stays held meanwhile.
- After the loop, `step.sendEvent("request-refunds", events)` for every `refund_required`
  booking (skip when empty).
- `inngest.createFunction({ id: "booking-hold-sweeper", triggers: [{ cron: "* * * * *" }],
concurrency: { limit: 1 } }, ...)`. Claims are `step.run("claim")` and
  `step.run("claim-unsettled")` with batch 50. Log `[bookings] hold sweeper` with counts per
  outcome only. No guest message (requirement 10).
- Register `bookingHoldSweeperFunction` and `bookingRefundFunction` in
  `src/app/api/inngest/route.ts`.

### 13. Agent: outbox kind and refund email

- `outbox-db.ts`: add `guest_booking_refunded` to `OutboxKind`; add `bookingRefundContext(bookingId)`
  over `outbox_booking_refund_email` returning `BookingRefundEmailContext | null`.
- `emails.ts`: `BookingRefundEmailContext` and `guestBookingRefundedEmail(ctx, webAppUrl)`:
  subject `Your booking for <unit> could not be kept`; text: "We could not keep your booking for
  <unit>, <start> to <end>: the nights were taken while your payment was being confirmed. Your
  payment of <formatPrice(amount_cents, currency)> has been refunded in full. It can take 5 to 10
  days to show on your statement." plus a link `<webAppUrl>/stay/<unit_id>` labelled "Pick other
  dates". No Stripe id. (The same wording covers the mismatch case; the host is flagged by the
  `conflict` event.)
- `process-outbox.ts`: `planGuestBookingRefunded`: missing `booking_id` fails; no context skips
  `booking_gone`; `payment_status !== "refunded"` skips `not_refunded`; no guest email skips
  `no_recipients`.
- `outbox-worker.ts`: wire the new dep.

### 14. Web: forward `checkout.session.expired`

- `apps/web/src/lib/booking-events.ts`: `BookingStripeEventData` becomes a union of the completed
  record and `{event_id, type: "checkout.session.expired", created, checkout_session_id,
booking_id}`. Keep the LANDMINE comment.
- `apps/web/src/lib/stripe-webhook.ts`: `normalizeBookingPaymentEvent` also handles
  `checkout.session.expired` with `mode === "payment"` and a UUID `metadata.booking_id`, returning
  the expired record; same id rule `stripe-booking-<evt_id>`, same send. Update the doc comments.
  No service role key, nothing written by the web app.
- No UI change: the trip page already shows "Expired" for an expired booking.

### 15. Tests in the apps

- `apps/web/src/lib/stripe-webhook.unit.test.ts`: replace "ignores an expired booking checkout"
  with: an expired booking session is normalized and sent with id `stripe-booking-<evt_id>` and no
  amount or intent; an expired session in `subscription` mode or without a UUID `booking_id` is
  ignored; a send failure answers 500.
- `apps/guest-communication-agent/tests/bookings/stripe-booking-event.unit.test.ts`: the expired
  branch calls release with `session_expired`, the event id and session id; `refund_required`
  sends one `booking/refund.requested` event with id `booking-refund-<booking_id>`; an invalid
  union member is non-retriable; replace the `payment_after_expiry` cases.
- `tests/bookings/hold-sweeper.unit.test.ts` (fakes only): each session state (none, complete+paid,
  open then expired, open whose expire errors and re-retrieve shows complete+paid, expired,
  complete+unpaid skipped); a Stripe error rejects the check (step retried) and never releases;
  legacy unsettled rows go through confirm; refund events only for `refund_required`; counts per
  outcome; currency uppercased; no log line contains a session URL.
- `tests/bookings/booking-refund.unit.test.ts`: nothing pending returns `nothing_to_refund` and
  calls no Stripe; an existing refund with this booking id is reused without create; create gets
  idempotency key `booking-refund-<payment_id>`, `reason: requested_by_customer` and
  `metadata.booking_id`; a failed existing refund is not reused; record is called with the refund
  id; `onFailure` handler logs the booking id and calls `record_booking_refund_failure`.
- `tests/outbox/emails.unit.test.ts`: refund email text with cents formatting (for example 20000
  EUR shows as the existing `formatPrice` output), dates, the `/stay/<unit_id>` link, no `pi_`,
  `ch_`, `re_` or `cs_` substring, HTML escaped.
- `tests/outbox/process-outbox.unit.test.ts`: the four plan branches of `guest_booking_refunded`.
- `tests/bookings/booking-expiry.integration.test.ts` (local stack, mocked Stripe client injected
  through the pure functions, skips like `stripe-booking-event.integration.test.ts`, own tenant via
  `createFixtureTenant`, deletes its `stripe_event` rows and the fixture):
  - Lane A: an expired event releases the hold, the payment is `expired`.
  - Lane B: a due hold with an `expired` session is released; a due hold whose mocked session is
    `complete`/`paid` is confirmed with two outbox rows.
  - Lane C: an expired booking whose nights another hold took gets `refund_required`; running
    `refundBooking` with a mocked Stripe records the refund once and writes exactly one
    `guest_booking_refunded` row; `bookingRefundContext` returns the email context.

### 16. Browser coverage

- None. The changed workspaces are the agent (a webhook and job service with no browser surface)
  and a server-only route and library in `apps/web`; the profile has no E2E suite and the web app
  shows no new UI (the trip page's "Expired" label already exists). The reviewer checks from the
  diff, the plan and the test output, per the profile's Review section.

### 17. Documentation

- `docs/design/multi-tenant.md` D5: replace the "Stripe webhook checkout.session.expired, or
  sweeper every minute" block with the two lanes (the sweeper asks Stripe first; release only on
  an expired or never-created session), the reconfirm rule (exclusion constraint plus `blocked_date`
  check; otherwise refund in full and email), "no guest message on expiry" (fix the "Additions
  after review" line that says the sweeper messages the guest), and an "As built in M4.5 (issue
  #164)" bullet with the lock order `stripe_event`, `property_unit`, `booking`, `payment`.
- `supabase/app_docs/booking-schema.md`: the new functions, the outcomes table, the reconfirm and
  refund rules, the mismatch rule, the late-hold conflict event, the lock order.
- `apps/web/app_docs/guest-booking.md`: the lanes with a small text sequence diagram, outcomes,
  manual steps with the Stripe CLI in test mode (`stripe listen --forward-to
localhost:3011/api/stripe/webhook`, `stripe checkout sessions expire <cs_id>`, simulating a late
  payment by expiring the hold in the local database and paying the open session, checking the
  refund in the test dashboard), known limits (a refund failing after retries stays
  `refund_pending` with `payment_failed {refund_failed}` and needs a manual refund in the Stripe
  dashboard; `create_booking_hold`'s inline stale-hold expiry does not ask Stripe, so a late
  payment there goes through the reconfirm or refund lane).
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: `guest_booking_refunded`,
  `outbox_booking_refund_email`, skip reasons.
- `docs/conditional-docs.md`: append "when to read" conditions to the existing entries for
  `supabase/app_docs/booking-schema.md` (changing `claim_expired_holds`,
  `release_booking_hold_system`, `record_booking_refund` or the reconfirm rule),
  `apps/web/app_docs/guest-booking.md` (changing the hold sweeper or the refund lane, testing
  expiry by hand) and `outbox-email-notifications.md` (changing the refund email).
- No em-dash anywhere: write plain hyphens or colons.

### 18. Validation

- Run every command in `Validation Commands`, fix failures without weakening any rule, type,
  RLS policy or test.

## Testing Strategy

### Unit Tests

- Agent: sweeper branches per session state, Stripe error retried (rejects, never releases), open
  session expired first and the re-retrieve fallback, refund lane (list before create,
  idempotency key, record, `onFailure`), refund email (cents formatting, no Stripe ids, link),
  outbox plan branches, webhook job expired branch and refund request.
- Web: the normalizer's expired branch and the webhook hand-off.

### Test Coverage

- `supabase/tests/booking_expiry.test.sql` (pgTAP): catches a hold released or reconfirmed wrongly,
  a late payment kept without a booking, a double refund email, a non-`'[)'` overlap check and a
  function callable by `anon`/`authenticated`; none of these functions exist today so it fails
  without the change.
- `supabase/tests/booking_expiry_concurrent.test.sql` (pgTAP, dblink): catches the release/confirm
  race leaving a paid payment on an expired booking, two bookings on the same nights after a
  reconfirm, and `skip locked` not skipping.
- `supabase/tests/booking_payment.test.sql` (pgTAP, updated): catches a regression to the M4.4
  `payment_after_expiry` dead end.
- `apps/guest-communication-agent/tests/bookings/hold-sweeper.unit.test.ts` (Vitest unit):
  catches releasing a paid hold, not expiring an open session first, swallowing Stripe errors.
- `apps/guest-communication-agent/tests/bookings/booking-refund.unit.test.ts` (Vitest unit):
  catches a second refund on retry and a missing idempotency key.
- `apps/guest-communication-agent/tests/bookings/stripe-booking-event.unit.test.ts` (Vitest unit,
  extended): catches the expired event not releasing and `refund_required` not starting a refund.
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts` and
  `process-outbox.unit.test.ts` (Vitest unit, extended): catch a Stripe id in the email, wrong
  money formatting and a refund email sent before the refund.
- `apps/guest-communication-agent/tests/bookings/booking-expiry.integration.test.ts` (Vitest
  integration on the local stack): catches a mismatch between the agent's RPC argument names and
  the SQL signatures for each lane.
- `apps/web/src/lib/stripe-webhook.unit.test.ts` (Vitest unit, extended): catches Lane A never
  reaching the agent (today the expired event is ignored).

### Edge Cases

- A hold with no payment row (Checkout never created) past its expiry.
- A Stripe session `open` after `expires_at` (clock skew) and `expire` refused because the
  session completed in between.
- Sweeper and webhook for the same booking at the same moment (confirm twice, refund twice,
  release a paid booking: never).
- Webhook redelivery of `checkout.session.expired` (`duplicate`), and an expired event for a
  booking already confirmed (`already_done`).
- Late payment where the other booking ends on the check-in day or a `blocked_date` ends on it
  (`'[)'`: still free, reconfirmed).
- Late payment on a `cancelled` booking.
- Legacy `payment_after_expiry` rows (payment `paid`, booking `expired`) with free or taken nights.
- Expired booking with an `open` payment left by `create_booking_hold`'s stale expiry, whose
  session turns out paid.
- Amount or currency mismatch on an open payment, on a hold and on an expired booking.
- Refund already created (retry after Stripe's 24 hour idempotency window): reused from
  `refunds.list`, never a second refund.
- Refund failing after all retries: `refund_pending` stays, one `payment_failed {refund_failed}`.
- `record_booking_refund` called twice: one event, one outbox row.
- `claim_expired_holds` with `batch_size` null, 0, negative, above 200.

## Acceptance Criteria

- An unpaid hold is released (booking `expired`, payment `expired`, `expired {reason}` event)
  within about 2 minutes after `hold_expires_at` by the `booking-hold-sweeper` cron, and the
  nights are free again.
- `stripe checkout sessions expire <cs_id>` in test mode releases the hold through the webhook
  (Lane A) within seconds.
- Late payment with free nights: booking `confirmed`, one `paid {late: true}` event, one
  confirmation email.
- Late payment with taken nights: the second guest keeps their booking; the first guest's payment
  is refunded once (`refunds.create` with key `booking-refund-<payment_id>`, reused on retry),
  `payment.status = 'refunded'`, one `guest_booking_refunded` email.
- Existing `payment_after_expiry` rows are reconfirmed or refunded by the sweeper, with an email in
  both cases.
- A mismatched paid session is refunded and flagged with a `conflict` event; a late hold confirmed
  over a `blocked_date` gets a `conflict` event.
- Sweeper and webhook running together never confirm twice, never refund twice, never release a
  paid booking (pgTAP concurrent tests).
- Every new function is service role only; `apps/web` never uses the service role key; every
  Stripe client goes through the test-key guard; logs carry ids only.
- `yarn check:em-dash` passes; typecheck, lint, format, knip, unit and integration tests, pgTAP
  and build pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types of the event union, outbox kind and new functions.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint rules in both apps.
- `yarn prettier --check .` - formatting, including the new SQL-adjacent docs and specs.
- `yarn knip` - no unused export from the new agent modules.
- `yarn check:em-dash` - no em-dash in any tracked file, this spec included.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit and integration tests (integration runs against the local stack when it is up).
- `yarn supabase start` - the local stack (idempotent) for the database tests.
- `yarn supabase db reset` - applies the new migration from scratch on the local database only.
- `yarn supabase test db` - every pgTAP file, including `booking_expiry.test.sql`, `booking_expiry_concurrent.test.sql` and the updated `booking_payment.test.sql`.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - again after the reset, so the integration tests run against the new schema.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - both apps build.
- `yarn turbo run build` - unfiltered, because `supabase/` changed.

## Notes

- No new dependency: `stripe`, `inngest` and `zod` are already in the agent.
- Deliberate deviations from the issue text, all for the owner's must-do additions or safety:
  - `confirm_booking_from_sweeper` also takes `checkout_session_id`, `amount_total` and `currency`
    so the sweeper applies the same mismatch rule as the webhook.
  - `release_booking_hold_system` takes an optional `checkout_session_id` (Lane A checks the
    session belongs to the booking) and also expires an `open` payment of a booking that is
    already `expired` (the payment left by `create_booking_hold`'s inline expiry).
  - Outcomes `already_done` and `already_refunded` are added to the `stripe_event` check, since
    `release_booking_hold_system` stores `already_done` with an event id.
  - The refund runs in a dedicated `booking-refund` function both lanes trigger, so its
    `onFailure` is per booking.
  - A second claim function `claim_unsettled_bookings` covers legacy `payment_after_expiry` rows
    and expired bookings with an `open` payment, so a payment is never stranded.
- Lock order change: `private.confirm_booking_payment` now locks the unit row before the booking
  row (needed for the "under the unit lock" checks); this matches `create_booking_hold` and
  `sync_blocked_dates`, so no cycle is introduced. Document it in the migration header and D5.
- `refund_pending` rows whose refund failed for good are not retried by the sweeper (a manual
  action in the Stripe dashboard, listed in known limits). A later slice may add a
  `charge.refund.updated` webhook for refunds that fail after Stripe accepted them.
- Separate charges and transfers: the transfer to the host happens only after check-out, so a
  refunded booking never has a transfer to reverse.
- No paid eval runs: the agent's prompt and tools do not change.
- Commits: `feat(db): ...` for the migration and pgTAP, `feat(guest-communication-agent): ...`,
  `feat(web): ...`, `docs: ...` (or one unscoped commit for a multi-workspace change). No
  `Co-Authored-By` line.
