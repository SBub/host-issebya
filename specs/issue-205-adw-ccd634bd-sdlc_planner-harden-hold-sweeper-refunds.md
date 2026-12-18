# Bug: M4.5 money fixes: isolate sweeper bookings, never lose or misdirect a refund, refund email reason and amount, dead holds on late payment, docs

## Metadata

issue_number: `205`
adw_id: `ccd634bd`
issue_json: `{"number":205,"title":"M4.5 money fixes: refunds never lost or misdirected, isolate sweeper items, refund email reason and amount, dead holds, docs", "body": "(see GitHub issue #205; folds in #202 and #203)"}`

## Bug Description

Follow-ups from the owner's review of PR #201 (issue #164, M4.5), plus two tech-debt findings of
the same PR (#202, #203). Six concrete defects, all on the money path of the booking flow:

1. **One bad booking stops the whole hold sweeper.** `sweepHolds`
   (`apps/guest-communication-agent/src/bookings/hold-sweeper.ts`) checks the claimed bookings one
   after another in one Inngest run. When `settleBooking` keeps throwing for one booking (Stripe
   `resource_missing` after "Delete all test data", or agent and web using keys of different Stripe
   accounts), its `check-<id>` step fails after its retries, the whole run fails, and the next
   minute's run claims the same oldest row first again (`claim_expired_holds` orders by
   `hold_expires_at`, `claim_unsettled_bookings` by `updated_at`). No hold behind it is ever
   released: its nights stay busy on the calendar and in the Airbnb export, and the stale refund
   re-send (`claim_stale_refunds`, which runs after the loop) never runs either.
   Expected: each booking is isolated; a failure is logged (`booking_id` and the Stripe error type
   only), counted as `error`, and the loop continues. A booking that failed 5 times in a row is
   skipped for 1 hour, and the claims order by `sweeper_retry_at nulls first`, then their old order.
2. **Refunds of a run are lost when a later check fails for good (#202).** The sweeper collects
   `refund_required` bookings and sends their `booking/refund.requested` events in one
   `step.sendEvent("request-refunds")` after the loop. The database work of each check step is
   already committed (payment `refund_pending`), so a later failing check cancels the send and the
   guest's money stays taken with no booking and no signal.
   Expected: the refund event of a `refund_required` booking is sent right after its check.
3. **Refund requested for the wrong booking on a booking-id mismatch (#203).**
   `private.apply_booking_payment` finds the payment by `checkout_session_id` and moves the payment
   of `payment.booking_id` to `refund_pending`, but `stripe-booking-event.ts` sends
   `bookingRefundEvent(event.booking_id)` (the metadata booking). `pending_booking_refund` then finds
   nothing (`nothing_to_refund`) and the real `refund_pending` payment is never refunded promptly.
   Expected: the refund event names the booking that owns the payment with that session.
4. **Refund email always blames "nights taken" and shows our amount, not Stripe's.**
   `guestBookingRefundedEmail` always says "the nights were taken while your payment was being
   confirmed", and both the `refunded` event (`record_booking_refund`) and the email
   (`outbox_booking_refund_email`) take the amount from our payment row, not from the refund Stripe
   returned.
   Expected: `record_booking_refund` stores `refund.amount` and `refund.currency` from Stripe on the
   `refunded` event and the email shows them; the sentence follows the reason of the
   `refund_requested` event: `nights_taken` (and `blocked_date_overlap`) keep today's text,
   `payment_mismatch` says "We could not confirm your payment for <unit>, <dates>.", a cancelled
   booking (`booking_cancelled`) says "Your booking was cancelled."
5. **A late payment is refunded when only a dead hold blocks the nights.**
   `private.settle_late_payment` does not expire the unit's stale holds first (as
   `create_booking_hold` does). A hold past `hold_expires_at` that the sweeper has not released yet
   still owns its nights under `booking_no_overlap`, so the reconfirm raises `exclusion_violation`
   and the guest is refunded although the nights are free.
   Expected: under the unit lock, the unit's stale holds are expired (one `expired` event each)
   before the reconfirm is tried. Also: never reconfirm (refund instead) when check-in is already in
   the past (property local day) or when `private.tenant_can_take_bookings` is false.
6. **Docs left behind.** `apps/web/app_docs/guest-booking.md` still calls refunds and expiry "M4.5"
   or "ignored", `docs/design/multi-tenant.md` around line 548 is stale on the sweeper and guest
   messages, `supabase/app_docs/booking-schema.md:43-44` still says the sweeper is future work, and
   `outbox-email-notifications.md` has no `guest_booking_refunded` row.

## Problem Statement

The sweeper's single-run design lets one failing booking block every other booking and silently
drop already-decided refunds; the webhook job can address a refund to a booking that has nothing to
refund; the late-payment path refunds stays it could keep (dead holds) and keeps stays it should
not (past check-in, tenant cannot take bookings); and the refund email lies about the reason and
may show an amount that differs from what Stripe actually refunded.

## Solution Statement

One new migration (never edit `20261218042318_booking_hold_expiry_refund.sql` or
`20261218054936_booking_conflict_host_cancel.sql`) plus focused changes in the agent:

- **Sweeper isolation (database):** a small table `public.booking_sweeper_failure`
  (`booking_id` PK, `tenant_id`, `failures`, `retry_at`, `last_error_type`, `updated_at`), RLS
  enabled with no policies, service role only. A separate table (not columns on `booking`) because
  every booking update rewrites `booking.updated_at` (moddatetime), which `claim_unsettled_bookings`
  orders by, and fires the booking triggers; failure bookkeeping must not touch the booking row.
  `public.record_sweeper_failure(booking_id, error_type)` increments `failures`, sets `retry_at =
now() + 1 hour` once `failures >= 5`, returns the new count. `public.clear_sweeper_failure
(booking_id)` deletes the row. `claim_expired_holds` and `claim_unsettled_bookings` are dropped
  and re-created (their return type gains `sweeper_failures integer`): they skip rows whose
  `retry_at > now()` and order by `f.retry_at nulls first`, then `hold_expires_at` /
  `updated_at` as today.
- **Sweeper isolation (agent):** the live `check` step catches the error of `settleBooking`
  itself, records it (`record_sweeper_failure`) and returns `"error"` with no Inngest step retry
  (the next minute's run is the retry); on success it clears the row when the claim reported
  `sweeperFailures > 0`. `sweepHolds` also wraps each `check` in `try/catch` so a step that still
  throws counts as `error` and the loop continues. Logs carry `booking_id` and the error type
  (Stripe `error.type`, else `error.name`) only, never a message or key.
- **Refund per booking (#202, option A):** `sweepHolds` sends the refund event of a
  `refund_required` booking right after its check with its own step,
  `step.sendEvent("request-refund-<booking_id>", bookingRefundEvent(bookingId))`. Stale refunds
  keep their batch send after the loop.
- **Refund target (#203):** new `public.booking_of_checkout_session(checkout_session_id text)
returns uuid` (service role only). On `refund_required`, the webhook job resolves the target with
  it in a step (`refund-target`) and sends the event for that booking, falling back to
  `event.booking_id` when it returns null.
- **Refund amount and reason:** `public.record_booking_refund` is dropped and re-created as
  `record_booking_refund(payment_id uuid, refund_id text, amount_cents bigint default null,
currency text default null)` (defaults keep two-argument callers working; null falls back to the
  payment row). The `refunded` event stores Stripe's amount and currency. `refund_requested` events
  written by `settle_late_payment` and the mismatch branch of `private.apply_booking_payment` gain a
  `reason` key. `public.outbox_booking_refund_email` is dropped and re-created with two more
  columns: `amount_cents`/`currency` come from the latest `refunded` event (coalesce the payment
  row), and `reason` is the latest `refund_requested` event's `reason`, else the latest `conflict`
  event's `reason` (rows written before this migration). `createOrReuseRefund` returns the
  refund's id, amount and currency (from `refunds.create` or the reused `refunds.list` item);
  `guestBookingRefundedEmail` picks its sentence by `ctx.reason`.
- **Late payment:** new `private.expire_stale_unit_holds(p_unit_id uuid)` (same update and
  `expired {reason: hold_expired}` events as `create_booking_hold`). `private.settle_late_payment`
  is re-created: reason `booking_cancelled` for a cancelled booking; `check_in_passed` when
  `start_date < private.unit_local_today(unit)`; `bookings_off` when
  `not private.tenant_can_take_bookings(tenant)`; otherwise expire the unit's stale holds, then the
  blocked-date check and the reconfirm as today. The two new reasons get a line in
  `hostBookingConflictEmail` and the guest refund email.

## Steps to Reproduce

1. Sweeper blocked: in `tests/bookings/hold-sweeper.unit.test.ts`, call `sweepHolds` with two
   claimed holds where `check` rejects for the first and returns `released` for the second. Today
   it rejects with the first error and never checks the second.
2. Lost refund (#202): `check` returns `refund_required` for booking A and rejects for booking B.
   Today `requestRefunds` is never called.
3. Misdirected refund (#203): in pgTAP, a payment of booking k1 with session `cs_m`; call
   `apply_booking_payment_event(..., 'cs_m', <booking k2>, ...)`. The payment of k1 becomes
   `refund_pending`; `pending_booking_refund(k2)` returns no row, and the agent sends
   `booking-refund-<k2>`.
4. Dead hold: unit A has an expired booking e1 with an open payment and a `hold` h1 over the same
   nights with `hold_expires_at < now()` (not yet swept). `apply_booking_payment_event` for e1's
   session returns `refund_required` with `conflict {reason: nights_taken}` although h1 is dead.
5. Email: `guestBookingRefundedEmail` for a `payment_mismatch` refund still says "the nights were
   taken"; `record_booking_refund(p, 're_x')` writes `amount_cents` from the payment row.

## Root Cause Analysis

- `sweepHolds` treats every check as all-or-nothing for the run: an exception from `check`
  propagates out of the loop, and the claims are deterministic (oldest first, no memory of
  failures), so the same poison row is first every minute. The refund send and the stale refund
  claim sit after the loop, so they share the poison row's fate.
- The webhook job assumes `event.booking_id` (session metadata) owns the payment, but
  `private.apply_booking_payment` acts on the payment found by session, whose `booking_id` can
  differ; the text outcome carries no booking id.
- `private.settle_late_payment` relies on `booking_no_overlap` to decide whether nights are free,
  but stale holds still count under that constraint until something moves them to `expired`;
  only `create_booking_hold` expired them. It also never re-checked bookability (past check-in,
  tenant Stripe readiness), which `create_booking_hold` checks through `private.booking_refusal`.
- `record_booking_refund` only receives the refund id, so it can only copy our payment amount;
  `refund_requested` carries no reason and the email context exposes none, so the email has one
  fixed sentence.

## Relevant Files

Use these files to fix the bug:

- `README.md`, `AGENTS.md`, `apps/guest-communication-agent/AGENTS.md` - conventions (comments only
  for landmines, step usage, integration test rules).
- `docs/design/multi-tenant.md` - D5 (payments, refunds, sweeper), D2 (constraints), testing plan
  (a new table needs isolation tests); line ~548 area to update.
- `docs/conditional-docs.md` - index; matched entries: `supabase/app_docs/booking-schema.md`,
  `supabase/app_docs/booking-conflict.md`, `apps/web/app_docs/guest-booking.md`,
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`.
- `supabase/migrations/20261218042318_booking_hold_expiry_refund.sql` - current
  `settle_late_payment`, `confirm_booking_payment`, `apply_booking_payment`, claims,
  `pending_booking_refund`, `outbox_booking_refund_email` (read only, never edit).
- `supabase/migrations/20261218054936_booking_conflict_host_cancel.sql` - current
  `record_booking_refund` (queues `guest_booking_cancelled` or `guest_booking_refunded`),
  `claim_stale_refunds`, `booking_event_conflict_alert` (read only, never edit).
- `supabase/migrations/20261218020029_booking_hold_checkout.sql` - `create_booking_hold`'s stale
  hold expiry (model for `private.expire_stale_unit_holds`), `private.booking_refusal`.
- `supabase/migrations/20261218011712_stripe_connect_account.sql` -
  `private.tenant_can_take_bookings`.
- `supabase/migrations/20261216203321_availability_quote.sql` - `private.unit_local_today`.
- `apps/guest-communication-agent/src/bookings/hold-sweeper.ts` - `settleBooking`, `sweepHolds`,
  the Inngest function.
- `apps/guest-communication-agent/src/bookings/booking-db.ts` - claim mapping (`ClaimedBooking`),
  RPC wrappers (`recordBookingRefundRpc`, new failure and target wrappers).
- `apps/guest-communication-agent/src/bookings/booking-refund.ts` - `createOrReuseRefund`,
  `refundBooking`, `liveRefundStripe`.
- `apps/guest-communication-agent/src/bookings/stripe-booking-event.ts` - refund target on
  `refund_required`.
- `apps/guest-communication-agent/src/bookings/events.ts` - `bookingRefundEvent`.
- `apps/guest-communication-agent/src/outbox/emails.ts` - `BookingRefundEmailContext`,
  `guestBookingRefundedEmail`, `conflictIntro`.
- `apps/guest-communication-agent/src/outbox/outbox-db.ts` - `bookingRefundContext` mapping.
- `apps/guest-communication-agent/tests/bookings/hold-sweeper.unit.test.ts`,
  `booking-refund.unit.test.ts`, `stripe-booking-event.unit.test.ts`,
  `booking-expiry.integration.test.ts`, `tests/outbox/emails.unit.test.ts` - tests to extend.
- `supabase/tests/booking_expiry.test.sql`, `booking_expiry_concurrent.test.sql`,
  `booking_conflict.test.sql` - existing pgTAP that touches the changed functions (fixtures and
  signatures to keep in step).
- `apps/web/app_docs/guest-booking.md`, `supabase/app_docs/booking-schema.md`,
  `supabase/app_docs/booking-conflict.md`,
  `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - docs to update.

### New Files

- `supabase/migrations/<timestamp>_booking_money_fixes.sql` - created with
  `yarn supabase migration new booking_money_fixes`.
- `supabase/tests/booking_sweeper_failure.test.sql` - table, RLS, isolation, record/clear, claim
  skip and order.
- `supabase/tests/booking_money_fixes.test.sql` - late payment over a dead hold, past check-in,
  tenant not bookable, refund reason on `refund_requested`, refund amount, refund email context,
  booking-id mismatch target.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read before changing

- Read `docs/design/multi-tenant.md` D5 and the testing plan, `supabase/app_docs/booking-schema.md`,
  `supabase/app_docs/booking-conflict.md`, and the functions named under Relevant Files.
- Confirm by grep that no later migration re-defines `settle_late_payment`,
  `apply_booking_payment`, the claims, `record_booking_refund` or `outbox_booking_refund_email`
  (today the latest definitions are in `20261218042318` and `20261218054936`).

### 2. New migration: sweeper failure table and functions

- `yarn supabase migration new booking_money_fixes`. Header comment in the repo's style: numbered
  list of what it does, lock order paragraph, issue #205 and D5. No em-dash anywhere.
- `create table public.booking_sweeper_failure (booking_id uuid primary key, tenant_id uuid not
null references public.tenant (id) on delete cascade, failures integer not null default 0 check
(failures >= 0), retry_at timestamptz null, last_error_type text null, updated_at timestamptz not
null default now(), constraint booking_sweeper_failure_booking_fkey foreign key (tenant_id,
booking_id) references public.booking (tenant_id, id) on delete cascade)`. `alter table ... enable
row level security`; no policy; `revoke all ... from anon, authenticated`; comments on the table
  and columns. Index `booking_sweeper_failure_retry_at_idx (retry_at) where retry_at is not null`
  is not needed (the claims join by primary key); skip it.
- `public.record_sweeper_failure(booking_id uuid, error_type text) returns integer`, plpgsql,
  security invoker, `set search_path = ''`: 22004 without `booking_id`; insert from the booking's
  `tenant_id` `on conflict (booking_id) do update set failures = failures + 1, last_error_type =
left(error_type, 100), updated_at = now(), retry_at = case when new failures >= 5 then now() +
interval '1 hour' else null end`; return the count (0 and no row for an unknown booking).
- `public.clear_sweeper_failure(booking_id uuid) returns void`: delete the row.
- Both: `revoke all ... from public, anon, authenticated; grant execute ... to service_role`;
  comment.
- `drop function public.claim_expired_holds(integer); create function ...` returning `(booking_id
uuid, checkout_session_id text, sweeper_failures integer)`: same body plus `left join
public.booking_sweeper_failure f on f.booking_id = k.id`, `and (f.retry_at is null or f.retry_at
<= now())`, `order by f.retry_at nulls first, k.hold_expires_at`, `coalesce(f.failures, 0)`,
  still `for update of k skip locked`. Same for `claim_unsettled_bookings` (`payment_status` kept,
  `order by f.retry_at nulls first, k.updated_at`). Re-grant to service_role only, re-comment.

### 3. Same migration: late payment over dead holds, past check-in, tenant not bookable

- `private.expire_stale_unit_holds(p_unit_id uuid) returns integer`: the `with expired as (update
public.booking ... status = 'expired' where property_unit_id = p_unit_id and status = 'hold' and
hold_expires_at < now() returning ...) insert into public.booking_event ... 'expired', {reason:
hold_expired}` of `create_booking_hold`, returns the count. Caller holds the unit lock. Revoke
  from public, anon, authenticated; grant to service_role. Do not change `create_booking_hold`.
- `create or replace function private.settle_late_payment(p_booking public.booking, p_payment_id
uuid)`: same signature and body, with the reason chain
  `booking_cancelled` -> `check_in_passed` (`p_booking.start_date <
private.unit_local_today(p_booking.property_unit_id)`) -> `bookings_off` (`not
private.tenant_can_take_bookings(p_booking.tenant_id)`) -> then `perform
private.expire_stale_unit_holds(p_booking.property_unit_id)` -> `blocked_date_overlap` ->
  reconfirm or `nights_taken`. The `refund_requested` event data gains `'reason', v_reason`.
  Update its comment (reasons, stale holds, lock order unchanged: unit, booking, payment, then other
  booking rows of the unit).
- `create or replace function private.apply_booking_payment(...)`: same body; its mismatch
  `refund_requested` gains `'reason', 'payment_mismatch'`.
- Replace the comment of `private.booking_event_conflict_alert` to list the two new reasons
  (`check_in_passed`, `bookings_off`); the trigger body needs no change (any `reason` alerts).

### 4. Same migration: refund target, amount and email context

- `public.booking_of_checkout_session(checkout_session_id text) returns uuid`, sql, stable,
  security invoker: `select p.booking_id from public.payment p where p.stripe_checkout_session_id =
...`. Service role only; comment.
- `drop function public.record_booking_refund(uuid, text)` and `create function
public.record_booking_refund(payment_id uuid, refund_id text, amount_cents bigint default null,
currency text default null)`: the `20261218054936` body with the `refunded` event's
  `amount_cents` = `coalesce(record_booking_refund.amount_cents, v_payment.amount_cents)` and
  `currency` = `upper(coalesce(record_booking_refund.currency, v_payment.currency))`; 22023 for a
  negative amount or a currency not matching `^[A-Za-z]{3}$`. Same email choice
  (`guest_booking_cancelled` vs `guest_booking_refunded`). Service role only; comment.
- `drop function public.outbox_booking_refund_email(uuid)` and re-create it (security definer,
  service role only) with columns `payment_status, guest_email, guest_name, unit_name, start_date,
end_date, amount_cents, currency, stay_path, reason`: `amount_cents`/`currency` from the latest
  `refunded` booking_event's data (lateral, `order by e.id desc limit 1`) coalesced with the
  payment row; `reason` = latest `refund_requested` event's `data ->> 'reason'`, else latest
  `conflict` event with a reason, else null. Comment.

### 5. pgTAP tests

- `supabase/tests/booking_sweeper_failure.test.sql` (use `tests.seed_two_tenants()` and the style
  of `booking_expiry.test.sql`): RLS enabled; anon and authenticated (members of tenant A and of
  tenant B) cannot select, insert, update or delete `booking_sweeper_failure` (isolation per the
  design rule); `record_sweeper_failure` counts 1..5, `retry_at` null before 5 and about one hour
  ahead at 5; `clear_sweeper_failure` deletes; `claim_expired_holds` skips a hold whose `retry_at`
  is in the future, returns it again once `retry_at` is past, after the holds with no failure row,
  and returns `sweeper_failures`; same for `claim_unsettled_bookings`; privileges (service role
  only) for the three functions.
- `supabase/tests/booking_money_fixes.test.sql`:
  - Tenant A made bookable (`update public.tenant set stripe_account_id = 'acct_...',
stripe_account_transfers_active = true, stripe_account_payouts_enabled = true`).
  - Dead hold: expired e1 (open payment) and a dead `hold` h1 on the same nights; a paid session for
    e1 returns `reconfirmed`, h1 is `expired` with one `expired {reason: hold_expired}` event. A live
    hold (future `hold_expires_at`) still gives `refund_required` with `nights_taken`.
  - Past check-in: expired booking starting yesterday (local day): `refund_required`, `conflict
{reason: check_in_passed}`, booking stays `expired`.
  - Tenant not bookable (tenant B without Stripe readiness, or A reset): `refund_required`,
    `conflict {reason: bookings_off}`.
  - `refund_requested` carries `reason` for `nights_taken`, `booking_cancelled` and
    `payment_mismatch`.
  - Booking-id mismatch (#203): payment of k1 with `cs_m`, event names k2: k1's payment is
    `refund_pending`, `booking_of_checkout_session('cs_m') = k1`, `pending_booking_refund(k1)`
    returns the row; unknown session returns null.
  - `record_booking_refund(p, 're_..', 19000, 'eur')` writes `refunded {amount_cents: 19000,
currency: EUR}`; the two-argument form still falls back to the payment amount; 22023 on a bad
    currency.
  - `outbox_booking_refund_email` returns Stripe's amount and the reason (`payment_mismatch`,
    `booking_cancelled`, `nights_taken`; a pre-existing row with only a `conflict` reason).
  - Privileges for `booking_of_checkout_session`, `record_booking_refund(uuid, text, bigint, text)`,
    `outbox_booking_refund_email(uuid)`, `private.expire_stale_unit_holds(uuid)`.
- Keep the existing tests in step (fixtures and signatures, never weaker assertions):
  - `booking_expiry.test.sql` and `booking_expiry_concurrent.test.sql`: make tenant A bookable in
    the fixtures so the `reconfirmed` cases still reconfirm; update the exact `refund_requested`
    jsonb expectations to include `reason`; update the privilege list entry
    `public.record_booking_refund(uuid, text)` to the new signature; adjust `plan(n)`. Make sure
    every late-payment fixture whose test expects `reconfirmed` starts on or after the local today.
  - `booking_conflict.test.sql`: check its `refund_requested` expectation (host cancel, unchanged)
    and the two-argument `record_booking_refund` calls still pass.

### 6. Agent: database wrappers

- `booking-db.ts`: `ClaimedBooking` gains `sweeperFailures: number` (mapped from
  `sweeper_failures`, default 0); add `recordSweeperFailureRpc(client, bookingId, errorType)`,
  `clearSweeperFailureRpc(client, bookingId)`, `bookingOfCheckoutSessionRpc(client, sessionId):
Promise<string | null>`; `recordBookingRefundRpc(client, paymentId, refund: { id, amountCents,
currency })` passing `amount_cents` and `currency`.

### 7. Agent: sweeper isolation and refund per booking

- `hold-sweeper.ts`:
  - `SettleOutcome` gains `"error"`; export a small `sweeperErrorType(error: unknown): string`
    (Stripe `error.type` when a string, else `error.name`, else `"unknown"`).
  - `sweepHolds` deps: replace `requestRefunds` by `requestRefund: (event: BookingRefundEvent) =>
Promise<unknown>` (per booking) and `resendRefunds: (events) => Promise<unknown>` (stale batch).
    In the loop: `try { outcome = await check(booking) } catch (error) { outcome = "error"; warn
ids and error type only }`; when `refund_required`, `await requestRefund(bookingRefundEvent(id))`
    right away (inside the same `try`, so a send failure counts as `error` and the stale claim
    re-sends after 10 minutes). Stale refunds as today, skipping ids already requested this run.
  - The live `check` step body: `try { outcome = await settleBooking(...); if
(booking.sweeperFailures > 0) await clearSweeperFailureRpc(...); return outcome } catch (error)
{ const type = sweeperErrorType(error); const n = await recordSweeperFailureRpc(..., type);
console.warn("[bookings] hold sweeper check failed", { booking_id, error_type: type,
failures: n }); return "error" }`. Extract it as a named, testable `checkBooking(booking, deps)`
    with `recordFailure` and `clearFailure` in its deps.
  - The Inngest wiring: `requestRefund: (event) => step.sendEvent(`request-refund-${event.data.
    booking_id}`, event)`, `resendRefunds: (events) => step.sendEvent("resend-refunds", events)`.
  - Update the top comment: isolation, 5 failures then 1 hour skip, refund sent per booking.
- Unit tests in `tests/bookings/hold-sweeper.unit.test.ts`:
  - a rejecting first check does not stop the second (`released` counted, `error: 1`);
  - one check returns `refund_required`, a later check rejects: `requestRefund` was called with
    `booking-refund-<A>` (the #202 regression);
  - `checkBooking` records the failure with the Stripe error type, returns `error`, logs no message
    or key; clears only when `sweeperFailures > 0` and the check succeeded;
  - replace the "propagates a failing check" case (now wrong) with the isolation case; update the
    other cases to the new deps; logs still carry no `cs_` or URL.

### 8. Agent: refund target on a mismatch (#203)

- `stripe-booking-event.ts`: `applyBookingPaymentEvent` gains a `refundTarget: (checkoutSessionId)
=> Promise<string | null>` dep; on `refund_required`, `const target = (await
refundTarget(event.checkout_session_id)) ?? event.booking_id` and send
  `bookingRefundEvent(target)`. Live wiring: `step.run("refund-target", () =>
bookingOfCheckoutSessionRpc(createAdminClient(), id))`.
- `tests/bookings/stripe-booking-event.unit.test.ts`: the refund event names the payment's booking
  when it differs from the metadata booking; existing case (same id) still passes.

### 9. Agent: Stripe refund amount and reason in the email

- `booking-refund.ts`: `RefundSummary` gains `amount` and `currency`; `RefundStripe.create`
  returns `{ id, amount, currency }`; `createOrReuseRefund` returns `{ id, amountCents, currency }`
  (currency uppercased) for both the reused and the created refund; `refundBooking`'s `record`
  receives it; result keeps `refund_id`.
- `tests/bookings/booking-refund.unit.test.ts`: the amount and currency of a created and of a
  reused refund reach `record`.
- `emails.ts`: `BookingRefundEmailContext` gains `reason: string | null`.
  `guestBookingRefundedEmail` first sentence by reason (unit and dates as today):
  - `nights_taken`, `blocked_date_overlap`: today's sentence;
  - `payment_mismatch`: "We could not confirm your payment for <unit>, <start> to <end>.";
  - `booking_cancelled`: "Your booking for <unit>, <start> to <end> was cancelled." (the issue's
    "Your booking was cancelled." with the stay named);
  - `check_in_passed`: "Your payment for <unit>, <start> to <end> arrived after the check-in day.";
  - `bookings_off`: "Your host can no longer take bookings for <unit>, <start> to <end>.";
  - anything else: "We could not keep your booking for <unit>, <start> to <end>."
    Amount line unchanged (now Stripe's amount). Subject unchanged.
    `conflictIntro` gains `check_in_passed` and `bookings_off` lines for the host.
- `outbox-db.ts`: map `reason`.
- `tests/outbox/emails.unit.test.ts`: one case per reason above (sentence present, "nights were
  taken" absent for the non-nights reasons), the amount shown is the context's; host conflict
  lines for the two new reasons.

### 10. Integration test

- `tests/bookings/booking-expiry.integration.test.ts`: make the fixture tenant bookable if a case
  expects `reconfirmed`; update calls of the re-shaped `recordBookingRefundRpc` and claims; add one
  case: `claimExpiredHoldsRpc` skips a hold after five `recordSweeperFailureRpc` calls.

### 11. Docs

- `apps/web/app_docs/guest-booking.md`: the outcome table (~169: `payment_after_expiry` and the
  "M4.5" wording; list `reconfirmed`, `refund_required`, `already_refunded`), the expiry and
  `checkout.session.expired` lines (~282-283) no longer "ignored"; update Known limits (#202 fixed,
  isolation and 1-hour skip, refund target by session).
- `docs/design/multi-tenant.md` ~548 (D5 sweeper): the sweeper never messages the guest on expiry;
  one failing booking is isolated and skipped for an hour after 5 failures.
- `supabase/app_docs/booking-schema.md` 43-44: the sweeper is built (M4.5) and points to the new
  functions; add `booking_sweeper_failure`, `record_sweeper_failure`, `clear_sweeper_failure`,
  `booking_of_checkout_session`, the new `record_booking_refund` signature, the `reason` on
  `refund_requested`, the two new conflict reasons.
- `supabase/app_docs/booking-conflict.md`: the two new payment conflict reasons.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: add the
  `guest_booking_refunded` row to the kinds table (cause `public.record_booking_refund`, dedupe
  `booking-refunded-<booking_id>`, payload `{booking_id}`, now) and describe the reason-based
  sentence and Stripe's amount.
- `docs/conditional-docs.md`: extend the `booking-schema.md` entry conditions with
  `booking_sweeper_failure` and the sweeper failure functions.

### 12. Browser coverage

- None: the change lives in `supabase/` and `apps/guest-communication-agent` (a webhook service
  ADW never starts); `apps/web` changes only in `app_docs`. No E2E exists and no page changes.

### 13. Validation

- Run every command under Validation Commands; fix until all pass. `yarn check:em-dash` must pass.

## Test Coverage

- Vitest unit, `tests/bookings/hold-sweeper.unit.test.ts`: "a failing first booking does not stop
  the second" and "a refund_required check's event is sent although a later check rejects"; both
  fail against today's `sweepHolds` (it rethrows and sends refunds only after the loop).
- Vitest unit, `tests/bookings/stripe-booking-event.unit.test.ts`: the refund event names the
  payment's booking on a booking-id mismatch; fails today (it uses the metadata booking).
- Vitest unit, `tests/bookings/booking-refund.unit.test.ts` and `tests/outbox/emails.unit.test.ts`:
  Stripe's amount reaches `record`, and one sentence per reason; fail today (id only, one fixed
  sentence).
- pgTAP, `supabase/tests/booking_money_fixes.test.sql`: late payment over a dead hold reconfirms
  (fails today with `refund_required`), past check-in and tenant not bookable refund (fail today
  with `reconfirmed`), `reason` on `refund_requested`, Stripe amount on `refunded`, refund email
  context, `booking_of_checkout_session`.
- pgTAP, `supabase/tests/booking_sweeper_failure.test.sql`: RLS and tenant isolation of the new
  table, failure counting, 1-hour skip and claim order.
- Vitest integration, `tests/bookings/booking-expiry.integration.test.ts`: the claim skips a
  booking after five recorded failures against the local stack.

## Validation Commands

Execute every command to validate the bug is fixed with zero regressions.

- `yarn turbo run test --filter=./apps/guest-communication-agent` before the fix, after adding the
  new sweeper and webhook unit tests: the isolation, #202 and #203 cases fail (reproduction).
- `yarn turbo run typecheck --filter=./apps/guest-communication-agent --filter=./apps/web` - types
  of the changed wrappers and email context.
- `yarn turbo run lint --filter=./apps/guest-communication-agent --filter=./apps/web` - lint.
- `yarn prettier --check .` - format (SQL, TS, Markdown).
- `yarn knip` - no dead exports left by the re-shaped deps.
- `yarn check:em-dash` - no em-dash in any tracked file, plan included.
- `yarn turbo run test --filter=./apps/guest-communication-agent --filter=./apps/web` - unit (and
  integration when the local stack runs) after the fix: all pass.
- `yarn turbo run build --filter=./apps/guest-communication-agent --filter=./apps/web` - build.
- `yarn supabase start` - local stack (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch locally.
- `yarn supabase test db` - every pgTAP file, the two new ones and the updated booking ones.
- `yarn turbo run test --filter=./apps/guest-communication-agent` again with the stack running, so
  `booking-expiry.integration.test.ts` runs instead of skipping.

## Notes

- New migration only; `20261218042318` and `20261218054936` stay untouched. Dropping and
  re-creating `claim_expired_holds`, `claim_unsettled_bookings`, `record_booking_refund` and
  `outbox_booking_refund_email` is needed because their signature or return type changes; re-apply
  their grants (service role only) and comments.
- Why a table rather than booking columns: booking updates rewrite `updated_at` (claim order of
  `claim_unsettled_bookings`) and fire booking triggers; the failure count is sweeper bookkeeping.
- Why the check step catches its own error: an Inngest step that throws is retried with backoff
  before the run sees the error, which would stall the one-at-a-time cron for minutes per bad row;
  catching inside the step makes the next minute's run the retry, and the 5-failure, 1-hour rule
  bounds the noise. The outer `try/catch` in `sweepHolds` covers a step that still throws (for
  example the database is down while recording the failure).
- Expiring stale holds in `settle_late_payment` accepts the same race `create_booking_hold`
  already accepts: a stale hold whose payment completes later is then settled as a late payment.
- Pre-existing, not changed here: `claim_stale_refunds` re-sends with the same event id
  `booking-refund-<booking_id>`, which Inngest drops within its 24-hour dedupe window.
- Seed tenants have no Stripe Connect readiness, so every pgTAP or integration fixture that expects
  `reconfirmed` must set it explicitly once `bookings_off` exists; this is a fixture change, not a
  weaker test.
- No new dependency. Stripe test mode only. Commits: `fix(db): ...` for `supabase/`,
  `fix(guest-communication-agent): ...` for the agent, `docs: ...` for docs.
