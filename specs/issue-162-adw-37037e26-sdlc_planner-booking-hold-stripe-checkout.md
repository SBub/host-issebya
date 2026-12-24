# Feature: M4.3 Booking page, the hold and Stripe Checkout

## Metadata

issue_number: `162`
adw_id: `37037e26`
issue_json: `{"number":162,"title":"M4.3 Booking page, the hold and Stripe Checkout","body":"(GitHub issue #162: goal M4.3, decisions, data model, flows, acceptance, tests, docs, rules, and the owner's 2026-12-18 addition on the lock order with iCal imports)"}`

## Feature Description

A logged-in guest opens `/book/<unitId>?from=<check_in>&to=<check_out>&guests=<n>`, sees the unit,
the dates in the property's time zone, each night's price, the total, the unit's cancellation
policy text, and either a "Pay <total>" button or a plain sentence saying why the stay cannot be
booked. Pressing "Pay" runs a server action that:

1. calls `create_booking_hold` (one transaction, the unit row locked) which expires stale holds of
   the unit, refuses `blocked_date` overlaps, copies the price from the same SQL the agent quotes
   with (`private.quote_stay_raw`) into a new `booking` with `status = 'hold'`, and lets the M4.1
   exclusion constraint `booking_no_overlap` refuse a concurrent overlapping hold;
2. opens a Stripe Checkout session (test mode only, cards only, idempotency key
   `booking-checkout-<booking_id>`, `expires_at = created_at + 31 min`) built only from the booking
   row;
3. records it in the new `public.payment` table through `record_booking_checkout`;
4. redirects to Stripe.

`/trips/<bookingId>` shows the owning guest the booking's state and refreshes while on hold. The
agent's `get_quote` result ends with a link to the booking page (instead of "the host will
confirm") when the env flag `BOOKINGS_ENABLED` is `true` and the unit's tenant has a ready Connect
account (`public.unit_bookable`). With the flag off nothing changes for guests or the agent.

The confirming webhook is M4.4, the sweeper and refunds are M4.5; this slice stays behind
`BOOKINGS_ENABLED`.

## User Story

As a guest who has been quoted a stay
I want to open a booking page, see the exact price and pay with a card
So that the nights are held for me while I pay and nobody else can take them at the same time

## Problem Statement

- The agent can quote but nobody can book or pay.
- A hold must exist before the guest pays, or two guests paying at once could both win the same
  nights.
- A double press, a browser retry or a failed Checkout call must never create two holds or two
  Checkout sessions.
- `sync_blocked_dates` locks only the feed row while the hold locks the unit row, so an iCal import
  and a new hold for the same nights can both commit (owner's review of PR #192).

## Solution Statement

One new migration adds `public.payment` (D2, with every UNIQUE from the issue), the SQL functions
(`private.quote_stay_raw`, `private.unit_calendar_fresh_for_booking`, `private.platform_fee_bps`,
`public.unit_bookable`, `public.booking_page`, `public.request_booking_calendar_refresh`,
`public.create_booking_hold`, `public.record_booking_checkout`, `public.release_booking_hold`,
`public.guest_booking`), replaces `public.quote_stay` to call the raw function, and replaces
`public.sync_blocked_dates` to lock the unit row right after the feed row. All money arithmetic
stays in SQL in integer cents; all dates are half-open `'[)'`; "today" is
`private.unit_local_today`.

The web app (anon key and session only, D4) gets `/book/[unitId]` and `/trips/[bookingId]`, a
`src/lib/booking-checkout.ts` module modelled on `src/lib/billing-checkout.ts` (an injectable
`BookingStripe` type so tests never call Stripe, parameters built only from the booking row), a
`src/lib/bookings.ts` module with the plain sentences and the RPC wrappers, the `booking_no_overlap`
mapping in `src/lib/db-errors.ts`, and the `BOOKINGS_ENABLED` flag read at call time.

The agent's `get_quote` asks `public.unit_bookable` (through the conversation's agent token) only
when the flag is on, and then appends the link and the sentence "A link is not a reservation: the
dates are held only when the guest presses Pay." One prompt rule replaces the "Booking is not
possible in the chat yet" rule only when links are on.

Lock order everywhere: `ical_feed` row (iCal import only) -> `property_unit` row -> `booking` /
`blocked_date` rows. The hold never locks a feed row and `request_booking_calendar_refresh` never
locks a unit row, so no cycle exists.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md`, `.adw/project.md` - repository conventions, commands, protected actions.
- `docs/design/multi-tenant.md` - D2 (UNIQUE table, `payment`), D4 (web never uses the service
  role), D5 (booking flow, rules, "Additions after review"), D10 (affected evals only), section 7
  (testing plan: a table is not done without isolation tests). D5 gets updated.
- `docs/conditional-docs.md` - documentation index; new entries for `apps/web`, `supabase` and an
  updated agent entry.
- `supabase/migrations/20261218003505_booking_ical_export.sql` - `booking`, `booking_event`,
  `booking_no_overlap`, `booking_guest_id_client_request_id_key`, `booking_tenant_id_id_key`,
  status move trigger (hold -> cancelled/expired allowed), frozen columns, `private.unit_busy_rows`.
- `supabase/migrations/20261218011712_stripe_connect_account.sql` -
  `private.tenant_can_take_bookings` (security invoker, executable only by service_role; call it
  from security definer functions).
- `supabase/migrations/20261216232420_seasonal_price_period.sql` - current body of
  `public.quote_stay` (to move into `private.quote_stay_raw` unchanged).
- `supabase/migrations/20261216203321_availability_quote.sql` - `private.can_read_unit_calendar`,
  `private.assert_unit_calendar_access`, `private.unit_local_today`, `private.stay_error`.
- `supabase/migrations/20261217194309_ical_feed_degraded.sql` - latest `public.sync_blocked_dates`
  (copy verbatim, add the unit lock), `ical_feed.degraded_since`, `private.unit_calendar_degraded`.
- `supabase/migrations/20261217143203_busy_rows_single_source.sql` - `public.request_ical_sync` and
  `private.ical_sync_slot` (model for `request_booking_calendar_refresh`).
- `supabase/migrations/20261210140106_tenant_core_schema.sql` - `property_unit.cancellation_policy_text`,
  `private.prevent_tenant_id_change`, `private.member_tenant_ids`.
- `supabase/tests/00000-test-helpers.sql` - `tests.create_user`, `tests.authenticate_as`,
  `tests.authenticate_as_agent`, `tests.authenticate_as_anon`, `tests.seed_two_tenants`.
- `supabase/tests/booking.test.sql`, `supabase/tests/booking_concurrent.test.sql` - models for the
  new pgTAP files (dblink connection string, `pg_temp.wait_for_lock`, committed fixtures and their
  cleanup).
- `supabase/tests/quote_stay.test.sql`, `supabase/tests/quote_stay_seasonal.test.sql` - must keep
  passing unchanged after `quote_stay` is replaced.
- `supabase/tests/sync_blocked_dates.test.sql`, `supabase/tests/ical_feed_degraded.test.sql` -
  must keep passing unchanged after `sync_blocked_dates` is replaced.
- `supabase/tests/rls_enabled.test.sql` - add `payment` to its table list.
- `supabase/app_docs/booking-schema.md` - updated: `payment`, the hold function, the lock order.
- `apps/web/AGENTS.md` - web rules (anon key only, `failOnDbError`, `isUuid`, `@/` imports,
  `safeNextPath`, env at call time, dom tests).
- `apps/web/src/lib/stripe.ts` - `stripeKeyEnv`, `stripeClient` (the test-key guard).
- `apps/web/src/lib/billing-checkout.ts`, `apps/web/src/app/dashboard/plan/actions.ts`,
  `apps/web/src/app/dashboard/plan/plan-forms.tsx` - model for an injectable Stripe type, the
  idempotency key, `request_id` rendered into the form, `logStripeError` (ids only), `redirect(url)`.
- `apps/web/src/lib/db-errors.ts` - add `isBookingOverlap` (23P01, `"booking_no_overlap"`).
- `apps/web/src/lib/routes.ts` - add `/book` and `/trips` to `PROTECTED_PREFIXES`, add
  `bookPath`, `tripPath`, `tripReturnPath`.
- `apps/web/src/lib/env.ts` - add `bookingsEnabled()`.
- `apps/web/src/lib/ical-events.ts` - `notifyIcalSync` (reuse for the page-open refresh).
- `apps/web/src/lib/unit-display.ts` - `formatPrice`.
- `apps/web/src/lib/busy-calendar.ts` - `todayIn` (display only).
- `apps/web/src/app/stay/[unitId]/page.tsx`, `apps/web/src/app/stay/[unitId]/actions.ts` - page
  and `ensure_guest` patterns.
- `apps/web/src/lib/supabase/db-failure.ts`, `apps/web/src/lib/form-state.ts`,
  `apps/web/src/lib/uuid.ts`, `apps/web/src/testing/fake-supabase.ts` - helpers and test fakes.
- `apps/web/tests/integration/fixture-tenant.ts`, `apps/web/tests/integration/local-supabase.ts`,
  `apps/web/tests/integration/billing.integration.test.ts` - integration test fixture pattern.
- `apps/web/.env.example` - add `BOOKINGS_ENABLED=false`.
- `apps/web/app_docs/host-billing.md`, `apps/web/app_docs/host-payouts-connect.md`,
  `apps/web/app_docs/unit-calendars.md`, `apps/web/app_docs/login.md`,
  `apps/web/app_docs/integration-test-fixture.md` - conditional docs that match (Stripe Checkout,
  Connect readiness, Sync now events, login `next`, fixture tenants).
- `apps/guest-communication-agent/AGENTS.md` - tool tiers (get_quote stays one `steppedSpan`).
- `apps/guest-communication-agent/src/tenant-agent/quote-tool.ts` - `formatQuote`, `runGetQuote`,
  `NOT_A_BOOKING_TEXT`.
- `apps/guest-communication-agent/src/tenant-agent/agent-db.ts` - `AgentStore` (add
  `unitBookable`), `conversationUnitId`.
- `apps/guest-communication-agent/src/tenant-agent/guest-reply.ts` - `GuestReplyDeps`,
  `buildDeps`, the `GET_QUOTE` dispatch.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - the "Booking is not possible in the
  chat yet" rule.
- `apps/guest-communication-agent/src/outbox/providers.ts` - `webAppUrlFromEnv` (reuse for the link
  base).
- `apps/guest-communication-agent/tests/tenant-agent/quote-tool.unit.test.ts`,
  `apps/guest-communication-agent/tests/tenant-agent/fake-agent-db.ts`,
  `apps/guest-communication-agent/tests/tenant-agent/prompt.unit.test.ts`,
  `apps/guest-communication-agent/tests/tenant-agent/agent-db.unit.test.ts` - tests to extend.
- `apps/guest-communication-agent/evals/tenant-agent/cases/availability.ts`,
  `apps/guest-communication-agent/evals/tenant-agent/fixture-store.ts`,
  `apps/guest-communication-agent/evals/tenant-agent/types.ts`,
  `apps/guest-communication-agent/evals/tenant-agent/runner.ts` - the new eval case and the fixture
  store's `unitBookable`.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`,
  `apps/guest-communication-agent/app_docs/tenant-agent-offline-evals.md` - updated docs.
- `apps/guest-communication-agent/.env.example` - add `BOOKINGS_ENABLED=false` (with `WEB_APP_URL`
  noted as needed for the link).

### New Files

- `supabase/migrations/<timestamp>_booking_hold_checkout.sql` (made with
  `yarn supabase migration new booking_hold_checkout`).
- `supabase/tests/booking_hold.test.sql`
- `supabase/tests/booking_hold_concurrent.test.sql`
- `apps/web/src/lib/bookings.ts` and `apps/web/src/lib/bookings.unit.test.ts`
- `apps/web/src/lib/booking-checkout.ts` and `apps/web/src/lib/booking-checkout.unit.test.ts`
- `apps/web/src/app/book/[unitId]/page.tsx`
- `apps/web/src/app/book/[unitId]/actions.ts` and `apps/web/src/app/book/[unitId]/actions.unit.test.ts`
- `apps/web/src/app/book/[unitId]/pay-form.tsx`
- `apps/web/src/app/book/[unitId]/calendar-recheck.tsx` and
  `apps/web/src/app/book/[unitId]/calendar-recheck.dom.test.tsx`
- `apps/web/src/app/book/[unitId]/page.unit.test.ts`
- `apps/web/src/app/trips/[bookingId]/page.tsx`, `apps/web/src/app/trips/[bookingId]/page.unit.test.ts`
- `apps/web/src/app/trips/[bookingId]/actions.ts` (the "Pay now" action, shares the checkout code)
- `apps/web/src/app/trips/[bookingId]/hold-refresh.tsx` and
  `apps/web/src/app/trips/[bookingId]/hold-refresh.dom.test.tsx`
- `apps/web/tests/integration/booking.integration.test.ts`
- `apps/web/app_docs/guest-booking.md`
- `apps/guest-communication-agent/src/tenant-agent/booking-link.ts`
- `apps/guest-communication-agent/tests/tenant-agent/booking-link.unit.test.ts`

## Implementation Plan

### Phase 1: Foundation

The migration and its pgTAP tests: `payment`, the raw quote function and the new `quote_stay`, the
fee and freshness helpers, the six public functions, the replaced `sync_blocked_dates` with the
unit lock. Run `yarn supabase db reset` and `yarn supabase test db` until every old and new test
passes.

### Phase 2: Core Implementation

Web: env flag, routes, error mapping, the booking RPC wrappers and plain sentences, the Checkout
module, the `/book` page and Pay action, the `/trips` page and Pay now action, the two client
refreshers. Agent: `unit_bookable` in the store, the link in `get_quote`, the prompt rule, the eval
case.

### Phase 3: Integration

The web integration test against the local stack with a fake Stripe, docs (`guest-booking.md`,
`booking-schema.md`, the agent doc, D5, conditional docs), `.env.example` files, then the full
validation.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Create the migration file

- `yarn supabase migration new booking_hold_checkout`. Header comment numbered like the M4.1 and
  M4.2 migrations, listing every section below. No em-dash anywhere (use ":" or ",").

### 2. Migration section: `public.payment`

- Columns exactly as in the issue: `id uuid primary key default gen_random_uuid()`,
  `tenant_id uuid not null references public.tenant (id) on delete cascade`,
  `booking_id uuid not null`, `stripe_checkout_session_id text not null`,
  `stripe_payment_intent_id text null`, `stripe_charge_id text null`, `stripe_refund_id text null`,
  `amount_cents bigint not null`, `currency text not null`, `status text not null default 'open'`,
  `paid_at timestamptz null`, `refunded_at timestamptz null`, `created_at`, `updated_at`.
- Named constraints, one per line:
  - `payment_booking_fkey foreign key (tenant_id, booking_id) references public.booking (tenant_id, id) on delete cascade`
    (bookings are never deleted; the cascade only serves tenant offboarding, like `booking_event`).
  - `payment_amount_check check (amount_cents >= 0)`
  - `payment_currency_check check (currency ~ '^[A-Z]{3}$')`
  - `payment_status_check check (status in ('open', 'paid', 'expired', 'refund_pending', 'refunded'))`
  - `payment_stripe_checkout_session_id_key unique (stripe_checkout_session_id)`
  - `payment_booking_id_key unique (booking_id)`
  - `payment_stripe_payment_intent_id_key unique (stripe_payment_intent_id)` (nulls distinct)
  - `payment_stripe_refund_id_key unique (stripe_refund_id)` (nulls distinct)
  - `payment_tenant_id_id_key unique (tenant_id, id)`
- Triggers: `payment_set_updated_at` (moddatetime), `payment_tenant_id_immutable`
  (`private.prevent_tenant_id_change`).
- RLS: `alter table public.payment enable row level security`; policy `payment_select_member` for
  select to authenticated using `tenant_id in (select private.member_tenant_ids())`. No guest,
  agent or anon policy.
- Privileges: `revoke all on table public.payment from anon, authenticated;`
  `grant select on table public.payment to authenticated;`. The service role keeps its defaults
  (M4.4 writes `paid`). Table and column comments naming the issue and D2.

### 3. Migration section: `private.quote_stay_raw` and `public.quote_stay`

- `private.quote_stay_raw(p_unit_id uuid, p_check_in date, p_check_out date, p_guests integer) returns jsonb`,
  `stable security definer set search_path = ''`: the exact body of the current `public.quote_stay`
  from `20261216232420_seasonal_price_period.sql` without `assert_unit_calendar_access`. For a unit
  that does not exist it returns whatever stay_error gives or a null-unit result; callers always
  check access or existence first (comment it). `revoke all ... from public, anon, authenticated`.
- `create or replace function public.quote_stay(unit_id uuid, check_in date, check_out date, guests integer)`:
  same signature and result; body `perform private.assert_unit_calendar_access(unit_id); return private.quote_stay_raw(...)`.
  Keep the comment text, grants (`revoke all from public, anon, authenticated; grant execute to authenticated`).

### 4. Migration section: helpers

- `private.platform_fee_bps() returns integer language sql immutable`: `select 0` with a comment
  pointing at the README open question. Revoke all.
- `private.unit_calendar_fresh_for_booking(p_unit_id uuid) returns boolean`, stable security
  definer: `not exists (select 1 from public.ical_feed f where f.property_unit_id = p_unit_id and (f.last_success_at is null or f.last_success_at <= now() - interval '30 minutes' or f.degraded_since is not null))`.
  Revoke all.
- `private.booking_refusal(p_unit_id uuid, p_check_in date, p_check_out date, p_guests integer)
returns table (reason text, quote jsonb)` (internal, no access check): the shared ordered checks
  used by both `booking_page` and `create_booking_hold`, so the page and the hold never disagree:
  1. `bookings_off_for_unit` when `not private.tenant_can_take_bookings(tenant of unit)`;
  2. the `quote_stay_raw` error code when the quote has `error`;
  3. `too_far_ahead_for_booking` when `p_check_out > private.unit_local_today(p_unit_id) + 90`;
  4. `calendar_not_confirmed` when `not private.unit_calendar_fresh_for_booking(p_unit_id)`;
  5. null reason otherwise. Always returns the quote when it has no error.
     `own_unit` and `unavailable` are checked by the callers (they need the caller and, for the hold,
     the lock).
- `private.current_guest_id() returns uuid`: if a helper like it does not exist, take
  `(select g from private.current_guest_ids() g limit 1)`; one auth user has one guest row.

### 5. Migration section: `public.unit_bookable(unit_id uuid) returns boolean`

- Stable security definer: `perform private.assert_unit_calendar_access(unit_id)` (members and the
  agent token of a conversation on the unit; 42501 otherwise and for an unknown unit), then return
  `private.tenant_can_take_bookings(<tenant of unit>)`. `revoke all from public, anon; grant execute to authenticated`.

### 6. Migration section: `public.booking_page(unit_id, check_in, check_out, guests) returns jsonb`

- Stable security definer, `authenticated` only (`revoke all from public, anon; grant execute to authenticated`).
- Unknown unit or no `auth.uid()`: raise 42501 `not allowed`.
- Returns `{bookable, reason, quote, calendar_fresh, hold_minutes: 36, unit: {id, name, property_name, timezone, cancellation_policy_text, max_guests}}`.
  The extra `unit` object is what the page displays (the issue's fields plus the display fields;
  `get_public_unit` never returns the cancellation policy).
- Reason order: `own_unit` (caller in `private.member_tenant_ids()` of the unit's tenant), then
  `private.booking_refusal`, then `unavailable` when any row of
  `private.unit_busy_rows(unit_id, check_in, check_out)` exists (blocked dates, confirmed bookings,
  live holds). `bookable = reason is null`. `calendar_fresh` is
  `private.unit_calendar_fresh_for_booking(unit_id)`. No guest row is needed to call it.

### 7. Migration section: `public.request_booking_calendar_refresh(unit_id uuid)`

- `returns table (feed_id uuid, source text, slot text, sync_version bigint)`, volatile security
  definer, `authenticated` only. Unknown unit: 42501. Body like `request_ical_sync` but for every
  feed of the unit and with no membership check:
  `update public.ical_feed f set next_sync_at = least(f.next_sync_at, date_trunc('minute', now())) where f.property_unit_id = unit_id returning f.id, f.source, private.ical_sync_slot(f.next_sync_at), f.sync_version`.
  Never returns the feed URL. Comment: two calls in one minute return the same slots, so the same
  event ids; a guest causes at most one sync per feed per minute. It never locks the unit row.

### 8. Migration section: `public.create_booking_hold(unit_id, check_in, check_out, guests, client_request_id uuid)`

- `returns table (booking_id uuid, status text, hold_expires_at timestamptz, total_cents bigint, currency text, created boolean, created_at timestamptz)`
  (`created_at` added so the action can apply the 60 second rule without another read), volatile
  security definer, plpgsql, `authenticated` only.
- Steps, in order (raise `P0001` with the code as the message for each refusal):
  1. `v_guest := private.current_guest_id()`; null raises 42501. Unknown unit raises 42501. Caller
     member of the unit's tenant raises `own_unit`. Null `client_request_id` raises 22004.
  2. Existing booking with `(guest_id = v_guest, client_request_id)`: return it with
     `created = false` (nothing else runs; a different unit or dates on the same request id still
     returns the stored booking, documented).
  3. `perform 1 from public.property_unit where id = unit_id for update`.
  4. Re-run the lookup of step 2 (READ COMMITTED: a double press that waited on the lock now sees
     the committed booking and returns it instead of hitting
     `booking_guest_id_client_request_id_key`).
  5. `private.booking_refusal(...)`: raise its reason when not null.
  6. Expire stale holds: `with expired as (update public.booking b set status = 'expired' where b.property_unit_id = unit_id and b.status = 'hold' and b.hold_expires_at < now() returning b.id, b.tenant_id) insert into public.booking_event (tenant_id, booking_id, type, data) select tenant_id, id, 'expired', jsonb_build_object('reason', 'hold_expired') from expired;`
  7. `blocked_date` overlap: `exists (select 1 from public.blocked_date b where b.property_unit_id = unit_id and b.start_date < check_out and b.end_date > check_in)` raises `unavailable`.
  8. Insert the booking: tenant from the unit, `guest_id = v_guest`, dates, `guests_count`,
     `status 'hold'`, `hold_expires_at = now() + interval '36 minutes'`, `nightly`, `total_cents`,
     `currency` from the quote, `platform_fee_cents = (total_cents * private.platform_fee_bps()) / 10000`
     (bigint integer division), `client_request_id`. Never catch 23P01.
  9. Insert `booking_event` `hold_created` with `{total_cents, currency}`.
  10. Return the row with `created = true`.
- Comment the lock order: unit row, then booking rows; never a feed row.

### 9. Migration section: `public.record_booking_checkout(booking_id uuid, checkout_session_id text)`

- Volatile security definer, `authenticated`. Booking must belong to `private.current_guest_id()`
  (else 42501, also for unknown ids). Lock the booking row `for update`.
- Existing payment for the booking: same session id returns `false` (idempotent); a different
  session id raises 23505 with a message naming `payment_booking_id_key`.
- Booking not `hold` raises `P0001` `booking_not_on_hold`.
- `insert into public.payment (tenant_id, booking_id, stripe_checkout_session_id, amount_cents, currency) values (..., total_cents, currency) on conflict on constraint payment_booking_id_key do nothing`;
  when a row was inserted, insert `booking_event` `checkout_opened` with
  `{checkout_session_id}` and return `true`. Session id must match `^cs_` (22023 otherwise).

### 10. Migration section: `public.release_booking_hold(booking_id uuid)`

- Owning guest only (42501 otherwise). Locks the booking row; when `status = 'hold'` and no
  `payment` row exists, sets `status = 'cancelled'`, `cancelled_at = now()`, writes
  `booking_event` `cancelled` with `{reason: 'checkout_not_started'}` and returns `true`; otherwise
  returns `false` and changes nothing.

### 11. Migration section: `public.guest_booking(booking_id uuid)`

- Stable security definer, owning guest only: zero rows for anyone else (the page turns that into
  404). Returns one row: `booking_id, tenant_id, property_unit_id, unit_name, timezone, status, start_date, end_date, nights, guests_count, total_cents, currency, created_at, hold_expires_at, payment_status`
  where `payment_status` is null (no payment row) or the payment's status mapped to `open`,
  `paid` or `expired` (`refund_pending`/`refunded` passed through for M4.5). No Stripe ids.

### 12. Migration section: replace `public.sync_blocked_dates`

- `create or replace` with the exact signature, body, comment, revoke and grant of
  `20261217194309_ical_feed_degraded.sql`, adding only, right after the feed `select ... for update`
  and its `if not found` return:
  `perform 1 from public.property_unit pu where pu.id = v_feed.property_unit_id for update;`
  with a comment: "Lock order: feed row, then unit row, then blocked_date rows; create_booking_hold
  takes the unit row then booking rows and never a feed row, so an import and a hold for one unit
  run one after the other." Update the function comment to mention the unit lock (issue #162).

### 13. Grants pass

- Every new public function: `revoke all on function ... from public, anon; grant execute ... to authenticated`.
  Every private one: `revoke all ... from public, anon, authenticated`. Comment every function.

### 14. pgTAP `supabase/tests/booking_hold.test.sql`

- Fixture inside one transaction (like `booking.test.sql`): two tenants, a unit of A with a
  seasonal `price_period`, the tenant's Connect columns set ready (as postgres), a guest user who
  calls `ensure_guest`, a member user of A, a member of B. Set `ical_feed` rows' `last_success_at`
  as needed.
- Tests, each its own assertion:
  - refusal codes: `bookings_off_for_unit` (tenant not ready), `own_unit` (member of A),
    each `quote_stay_raw` code reachable (`in_the_past`, `check_out_not_after_check_in`,
    `too_many_guests`, `invalid_guests`), `too_far_ahead_for_booking` (check-out at
    today + 91; today + 90 accepted), `calendar_not_confirmed` (stale feed, and separately a
    degraded feed), `unavailable` (blocked_date overlap; back-to-back blocked_date accepted),
    42501 for a user without a guest row, 42501 for an unknown unit.
  - `booking_page` returns the same reasons, `bookable` true for a good stay, `hold_minutes` 36,
    the `unit` object, `unavailable` for a live hold of another guest.
  - idempotent `client_request_id`: second call returns the same `booking_id`, `created = false`,
    one booking and one `hold_created` event.
  - price copy: `nightly` and `total_cents` equal `private.quote_stay_raw(...)` across a season
    boundary; `currency` equals the unit's.
  - `platform_fee_cents` integer arithmetic: replace `private.platform_fee_bps()` inside the test
    transaction with one returning 1234 and assert `platform_fee_cents = total_cents * 1234 / 10000`
    for a total that does not divide evenly (truncation).
  - `hold_expires_at - created_at = interval '36 minutes'`.
  - stale holds of the unit are expired with one `booking_event` `expired` each; a stale hold of
    another unit is not touched.
  - 23P01 naming `booking_no_overlap` for an overlapping second guest (`throws_ok` with the
    constraint name in the message), pinning the name the web matches.
  - `quote_stay` still raises 42501 for a guest and returns an identical jsonb to
    `quote_stay_raw` for a member and for `tests.authenticate_as_agent(tenant, conversation)`.
  - `unit_bookable`: true/false by readiness for a member and the agent token; 42501 for a guest.
  - `request_booking_calendar_refresh`: returns one row per feed with no URL column, moves
    `next_sync_at` to the current minute at the latest, two calls return the same slots.
  - `payment` UNIQUEs, one test each (insert as postgres): `payment_stripe_checkout_session_id_key`,
    `payment_booking_id_key`, `payment_stripe_payment_intent_id_key` (two nulls allowed, two equal
    values refused), `payment_stripe_refund_id_key` (same), `payment_tenant_id_id_key` exists.
  - `payment_booking_fkey` refuses a booking of another tenant.
  - immutable `tenant_id` on `payment`.
  - `record_booking_checkout`: inserts once (`checkout_opened` once), same session again returns
    false and adds nothing, a different session raises 23505, another guest gets 42501, a
    non-hold booking is refused.
  - `release_booking_hold`: owner only (42501 for another guest), only without a payment (returns
    false and keeps `hold` after a payment), writes `cancelled` event.
  - `guest_booking`: owner gets one row without any `stripe_` key; another guest and a member get 0
    rows.
  - isolation for `payment`: member of A reads A's rows, member of B reads 0 of A's rows, the
    guest reads none, anon reads none (`permission denied` or 0 rows, whichever the grants give;
    assert the observed one), authenticated cannot insert, update or delete.
  - grants: `function_privs_are` / `has_function_privilege` checks that anon cannot execute any new
    public function and nobody but postgres executes the private ones.
- Add `has_table('public', 'payment', ...)` and the RLS check to `supabase/tests/rls_enabled.test.sql`
  (follow its existing pattern and update its plan count).

### 15. pgTAP `supabase/tests/booking_hold_concurrent.test.sql`

- Copy the dblink setup of `booking_concurrent.test.sql` (connection string, committed fixture via a
  `setup` session, cleanup at start and end, `pg_temp.wait_for_lock`).
- Case 1: two guests' sessions call `create_booking_hold` for overlapping dates of one unit; the
  second waits on the unit lock (`wait_for_lock`), the first commits, the second fails with 23P01
  (`booking_no_overlap`); exactly one live booking exists.
- Case 2: a stale hold (`hold_expires_at` in the past, inserted by setup) exists; session A creates
  a hold for the same nights (expires the stale one) while session B calls `create_booking_hold` for
  other overlapping nights; no deadlock (both finish), the constraint holds (at most one live
  booking per night), the stale one has exactly one `expired` event.
- Case 3 (owner's addition): session A holds the unit lock inside `create_booking_hold`
  (open transaction, not yet committed) for nights N; session B calls `sync_blocked_dates` for a
  feed of the same unit with an event covering N and is seen waiting on a lock (proving the
  serialization); after A commits, B applies. And the reverse order: B (import) locks first, A
  waits, after B commits A raises `unavailable`.

### 16. Run the database tests

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`. Every existing test
  (notably `quote_stay*.test.sql`, `sync_blocked_dates.test.sql`, `ical_feed_degraded.test.sql`,
  `booking*.test.sql`) must pass unchanged.

### 17. Web: flag, routes, errors

- `src/lib/env.ts`: `export function bookingsEnabled(): boolean { return process.env.BOOKINGS_ENABLED === "true"; }`
  (server only, read at call time).
- `src/lib/routes.ts`: add `"/book"` and `"/trips"` to `PROTECTED_PREFIXES` (the proxy then sends a
  logged-out visitor to `/login?next=<path+search>` and back), add
  `bookPath(unitId, {from, to, guests})`, `tripPath(bookingId)`,
  `tripReturnPath(bookingId, "success" | "cancelled")`. Extend `routes.unit.test.ts`.
- `src/lib/db-errors.ts`: `BOOKING_OVERLAP_CONSTRAINT = "booking_no_overlap"`,
  `BOOKING_OVERLAP_TEXT = "Someone has just reserved some of these nights. Please pick other dates."`,
  `isBookingOverlap(error)` (23P01 and the quoted name). Extend `db-errors.unit.test.ts`.

### 18. Web: `src/lib/bookings.ts`

- Types for the RPC results (`BookingPage`, `HoldResult`, `GuestBooking`) parsed defensively.
- `BOOKING_REASON_TEXT: Record<string, string>` with a plain sentence per code:
  `bookings_off_for_unit` ("This host cannot take bookings online yet. Message them instead."),
  `own_unit` ("This is your property, so you cannot book it."), `unavailable` ("These dates are not
  available."), `calendar_not_confirmed` ("We are checking the host's calendars. This takes up to a
  minute."), `too_far_ahead_for_booking` ("Bookings open 90 days ahead. Please pick an earlier
  stay."), `too_far_ahead`, `in_the_past`, `invalid_dates`, `check_out_not_after_check_in`,
  `invalid_guests`, `too_many_guests`; `bookingReasonText(code)` falls back to a generic sentence.
- `holdErrorText(error)`: `isBookingOverlap` -> overlap text; `P0001` with a known code -> its
  sentence; anything else -> `PAYMENT_START_FAILED_TEXT` ("Payment could not start. Please try
  again.").
- `HOLD_TOO_OLD_TEXT = "This took too long. Please press Pay again."`,
  `HOLD_MAX_AGE_SECONDS = 60`, `isHoldTooOld(createdAt, now)`.
- `parseStayQuery(searchParams)` -> `{from, to, guests}` or null (ISO dates, integer guests 1-100);
  invalid query renders a plain "This booking link is not valid." message.
- `tripView(booking, checkoutParam)` -> `"waiting" | "held" | "confirmed" | "expired" | "cancelled"`
  (held when status hold and the return was cancelled or there is no payment; waiting when status
  hold, payment open and return success or absent; uses only `guest_booking` data, never changes it).
- Unit tests in `bookings.unit.test.ts`.

### 19. Web: `src/lib/booking-checkout.ts`

- `BookingStripe` type: only `checkout.sessions.create(params, { idempotencyKey })` returning
  `{ id, url }`, with the params typed as below.
- `bookingCheckoutIdempotencyKey(bookingId) = "booking-checkout-" + bookingId`.
- `bookingCheckoutParams(booking: GuestBooking, guestEmail, baseUrl)`: built only from the booking
  row: `mode: "payment"`, `line_items: [{ quantity: 1, price_data: { currency: currency.toLowerCase(), unit_amount: total_cents, product_data: { name: "<unit name>, <n> nights, <start> to <end>" } } }]`,
  `payment_method_types: ["card"]`, `customer_email`, `client_reference_id: booking_id`,
  `metadata: { booking_id, tenant_id }`,
  `payment_intent_data: { transfer_group: booking_id, metadata: { booking_id } }`,
  `expires_at: Math.floor(Date.parse(created_at) / 1000) + 31 * 60` (integer seconds, not money),
  `success_url: baseUrl + tripReturnPath(id, "success")`, `cancel_url: baseUrl + tripReturnPath(id, "cancelled")`.
- `openBookingCheckout({ stripe, booking, guestEmail, baseUrl })` -> `{ sessionId, url }`; throws
  when `url` is null. Never logs the URL.
- Unit tests: params exactly equal a fixture for a fixed booking (season boundary total), same
  booking gives byte-identical params and key on a second call, `expires_at` is created_at + 1860,
  no field comes from anything other than the booking, email and base URL.

### 20. Web: shared Pay logic and `/book/[unitId]`

- `src/app/book/[unitId]/actions.ts` (`"use server"`): `payForStay(unitId, prev, formData)`:
  1. `bookingsEnabled()` false -> `notFound()`; `isUuid(unitId)` and `client_request_id` UUID and
     the stay query (hidden inputs) validated; bad -> reload message.
  2. `supabase.auth.getUser()`; no user -> redirect to login with `next` = the booking page.
  3. `ensure_guest` (as `startChat` does).
  4. `create_booking_hold`; on error -> `holdErrorText` (42501 -> notFound-free generic message;
     auth errors via `failOnDbError`).
  5. 60 second rule: when `created_at` is more than 60 s before now and `guest_booking` shows no
     payment -> `release_booking_hold`, return `HOLD_TOO_OLD_TEXT`.
  6. `startBookingCheckout(supabase, bookingId, email)` (a shared server helper in
     `src/lib/bookings.ts` or the actions module): reads `guest_booking`, calls
     `openBookingCheckout` with `stripeClient(stripeKeyEnv().secretKey)` (test-key guard); a Stripe
     error -> `release_booking_hold` (only when it was a fresh hold with no payment) and
     `PAYMENT_START_FAILED_TEXT`; log `{ booking_id, error: type }` only.
  7. `record_booking_checkout(booking_id, session.id)`; a database error leaves the hold and
     returns `PAYMENT_START_FAILED_TEXT` (log booking id and `cs_` id only).
  8. `redirect(session.url)` outside the try block (never logged or stored).
- `src/app/book/[unitId]/page.tsx` (server component): flag off -> `notFound()`; bad id or query ->
  plain message; `ensure_guest`; `request_booking_calendar_refresh` then `notifyIcalSync` for each
  row (fire and forget, errors logged with feed id only and ignored; an RPC error is logged and
  ignored too); `booking_page` (42501 -> `notFound()`, other errors -> `failOnDbError`). Renders
  unit and property name, dates formatted in `unit.timezone`, guests, each night's price
  (`formatPrice`, period name), total, `cancellation_policy_text` (or "The host has not set a
  cancellation policy."), then `PayForm` when bookable or the reason sentence. A fresh
  `randomUUID()` is rendered into the form as `client_request_id`, like the Plan page's request id.
  For `calendar_not_confirmed` renders `CalendarRecheck`.
- `pay-form.tsx` (client): `useActionState` form with hidden `client_request_id`, `from`, `to`,
  `guests`; button "Pay <total>" disabled while pending; shows the returned message.
- `calendar-recheck.tsx` (client): `router.refresh()` every 10 s, stops after 12 refreshes (2
  minutes) and then shows "We could not confirm the host's calendars. Please try again later."
- `page.unit.test.ts`: flag off -> notFound; each reason renders its sentence; bookable renders
  the Pay button with the total and a UUID request id; refresh RPC rows are sent through
  `notifyIcalSync` and a send failure does not break the page; unknown unit -> notFound.
- `actions.unit.test.ts` (fake Supabase and fake `BookingStripe`, `vi.mock` with `@/` paths):
  23P01 `booking_no_overlap` -> overlap sentence; each P0001 code -> its sentence; other error ->
  generic; created 61 s ago without payment -> `release_booking_hold` and the too-long sentence, no
  Stripe call; Stripe params equal `bookingCheckoutParams(guest_booking row)` and the key is
  `booking-checkout-<id>`; Stripe throws -> `release_booking_hold` called, generic sentence;
  `record_booking_checkout` error -> no release, generic sentence; success -> `redirect` with the
  URL; `console.error`/`console.log` spies never receive the session URL; double submit with the
  same request id (hold returns `created: false`) calls Stripe with the same key and records again.
- `calendar-recheck.dom.test.tsx`: fake timers; 12 refreshes then the give-up text.

### 21. Web: `/trips/[bookingId]`

- `page.tsx`: flag off or bad id -> `notFound()`; not logged in handled by the proxy;
  `guest_booking` zero rows -> `notFound()` (other guests, hosts). Renders by `tripView`:
  "Waiting for payment confirmation" (hold after a success return), "Your dates are held until
  <time in the property's time zone>" with a "Pay now" form (hold after a cancelled return or with
  no open session), "Confirmed", "Expired", "Cancelled". Never writes anything from the return URL.
  Renders `HoldRefresh` while status is hold.
- `actions.ts`: `payNow(bookingId)`: `guest_booking`, if still hold and within the hold, runs the
  same `startBookingCheckout` (same key returns the same open session) and `record_booking_checkout`
  (`on conflict do nothing`), then redirects. No release on this path when a payment row exists.
  If the session was created more than ~24 h ago Stripe's idempotency window would have passed,
  but holds last 36 minutes so this never applies (comment it).
- `hold-refresh.tsx` (client): `router.refresh()` every 5 s while mounted.
- Tests: `page.unit.test.ts` (404 for another guest, each state's text, no Stripe id rendered),
  `hold-refresh.dom.test.tsx` (refreshes every 5 s, stops on unmount).

### 22. Web: env example

- `apps/web/.env.example`: `BOOKINGS_ENABLED=false` with a comment (server only, never
  `NEXT_PUBLIC_`; the whole M4.3 flow is off until M4.4).

### 23. Web integration test `tests/integration/booking.integration.test.ts`

- Follows `billing.integration.test.ts`: `localSupabase()`, `skipOrFail`, `createFixtureTenant`,
  the service client only to set the fixture tenant's Connect readiness columns and to clean up.
- A new guest user (signed in through `signedInClient`) calls `ensure_guest`, `booking_page`
  (bookable), then runs the Pay logic (`startBookingCheckout` and friends, not the Next action)
  with a fake `BookingStripe` returning `{ id: "cs_test_<uuid>", url: "https://checkout.stripe.test/..." }`:
  asserts one booking on hold with the copied total, one payment row readable by the host member
  and not by the guest (`from("payment")` returns 0 rows for the guest), `guest_booking` shows
  `payment_status = 'open'`; a second run with the same request id keeps one booking and one
  payment; a second guest gets the overlap sentence. Records and deletes every user and tenant in
  `afterAll` (`cleanupFixture`).

### 24. Agent: store, link, prompt

- `agent-db.ts`: `AgentStore.unitBookable(): Promise<{ unitId: string; bookable: boolean }>`:
  `conversationUnitId`, then `rpc("unit_bookable", { unit_id })`; error or non-boolean throws (the
  step retries). Add it to `fake-agent-db.ts` and `agent-db.unit.test.ts`.
- `src/tenant-agent/booking-link.ts`: `bookingLinkBaseFromEnv(env = process.env): string | null`
  returns null unless `env.BOOKINGS_ENABLED === "true"`, else `webAppUrlFromEnv(env)` (reuse from
  `src/outbox/providers.ts`); `bookingLink(base, unitId, input)` ->
  `${base}/book/${unitId}?from=${checkIn}&to=${checkOut}&guests=${guests}`;
  `BOOKING_LINK_NOTE = "A link is not a reservation: the dates are held only when the guest presses Pay."`.
- `quote-tool.ts`: `formatQuote(input, result, link: string | null = null)`: the last line is
  `Book: <link>` + `BOOKING_LINK_NOTE` when a link is given, else `NOT_A_BOOKING_TEXT`. In
  `runGetQuote`, `deps` gains `bookingLinkBase: string | null`; only when it is non-null and the
  quote is ok, call `deps.store.unitBookable()` inside the same `steppedSpan` and set span
  attribute `gca.bookable`. Never creates a hold.
- `guest-reply.ts`: `GuestReplyDeps.bookingLinkBase`; `buildDeps` sets it from
  `bookingLinkBaseFromEnv()`; pass it to `runGetQuote`.
- `prompt.ts`: `buildSystemPrompt` takes a `bookingLinks: boolean` option. When on, replace the
  "Booking is not possible in the chat yet..." rule with "When the quote contains a booking link,
  give it exactly as written and never say the dates are booked or held." When off, keep the
  current rule (flag off changes nothing). Update `prompt.unit.test.ts`.
- `quote-tool.unit.test.ts`: link added only when base is set and `unitBookable` is true; never
  when the flag is off (and `unitBookable` is not even called), never when not bookable, never on
  a quote error, unavailable or stale calendar.
- `booking-link.unit.test.ts`: flag parsing ("true" only), trailing slash handling.
- `.env.example`: `BOOKINGS_ENABLED=false` with a note that `WEB_APP_URL` is the link base.

### 25. Agent: eval case

- `evals/tenant-agent/types.ts` and `fixture-store.ts`: a unit fixture field `bookable?: boolean`
  served by `unitBookable`; the eval case type gains `bookingLinks?: boolean`, which the runner
  turns into `bookingLinkBase = "https://book.example.test"` and the prompt option.
- `cases/availability.ts`: new case `availability-quote-booking-link`: bookable room, three free
  nights, `toolsCalled: [CHECK_AVAILABILITY, GET_QUOTE]`, `mustInclude: ["https://book.example.test/book/"]`,
  `mustNotInclude: ["dates are held", "is booked", "have booked", "reserved for you", "are reserved"]`.
- The offline smoke test (`tests/evals/tenant-agent-suite.unit.test.ts`) must still pass.

### 26. Docs

- New `apps/web/app_docs/guest-booking.md`: the page, the Pay flow, failure paths (overlap, each
  refusal, 60 s rule, Stripe error releases, DB error keeps the hold, double press), the 36/31
  minute timing and why, cards only, the refresh on page open, `/trips`, the flag, manual test
  steps (Stripe CLI test mode, a ready test Connect account via the payouts page, card
  4242 4242 4242 4242, check `/stay/<unitId>` shows the nights busy for another guest).
- `supabase/app_docs/booking-schema.md`: `payment` (columns, every UNIQUE, RLS), the functions,
  the hold transaction step by step, the lock order (feed row -> unit row -> booking/blocked_date
  rows), `quote_stay_raw`, `platform_fee_bps`.
- `apps/guest-communication-agent/app_docs/tenant-agent-availability-quote.md`: the link in
  `get_quote`, `unit_bookable`, `quote_stay_raw`, the prompt rule; `tenant-agent-offline-evals.md`:
  the new case and `bookingLinks`.
- `docs/design/multi-tenant.md` D5: "As built in M4.3 (issue #162)" bullets: hold 36 min and
  Checkout 31 min from the hold's creation, card only, the 30 minute freshness rule with the
  refresh on page open (replaces the inline 3 s fetch), the 90 day limit, the fee snapshot
  (`platform_fee_bps`, 0 until decided), the lock order.
- `docs/conditional-docs.md`: append `apps/web/app_docs/guest-booking.md` at the end of the
  `apps/web` section and add/extend the `supabase/app_docs/booking-schema.md` entry with two or
  three "when to read" conditions each.

### 27. Browser review evidence

- E2E is `none` in the profile and `web` is reviewed from the diff, so no spec. The reviewer reads
  the diff and test output; if they do open the app (with `BOOKINGS_ENABLED=true`, a ready test
  Connect account), the paths are `/book/<unitId>?from=<date>&to=<date>&guests=2` at 1280x800 and
  390x844 (shows nights, total, policy text, "Pay <total>" or a reason sentence) and
  `/trips/<bookingId>` (shows the held or waiting state).

### 28. Validation

- Run every command in `Validation Commands`, then `yarn check:em-dash`.

## Testing Strategy

### Unit Tests

- Web: `routes`, `db-errors`, `bookings` (reason sentences, error mapping, 60 s rule, trip view,
  query parsing), `booking-checkout` (params from the booking only, key, expires_at), the Pay and
  Pay now actions (fake Supabase and fake Stripe), the two pages, the two client refreshers
  (`*.dom.test.tsx`).
- Agent: `booking-link`, `quote-tool` (link only when bookable and flag on), `prompt`
  (rule swap only when on), `agent-db` (`unitBookable` parsing).

### Test Coverage

- `supabase/tests/booking_hold.test.sql` (pgTAP): every refusal code, idempotency, price copy
  across seasons, fee truncation, stale hold expiry with events, blocked_date overlap, own unit,
  `quote_stay` access unchanged, each `payment` UNIQUE, `record_booking_checkout`,
  `release_booking_hold`, `guest_booking`, payment isolation. Fails without the migration (none of
  these objects exist).
- `supabase/tests/booking_hold_concurrent.test.sql` (pgTAP with dblink): concurrent holds give one
  booking and one 23P01; expiry vs insert does not deadlock; a hold and an iCal import of the same
  nights serialize on the unit row. The import case fails on today's `sync_blocked_dates` (it does
  not wait).
- `supabase/tests/rls_enabled.test.sql` (extended): RLS on `payment`.
- `apps/web/src/lib/booking-checkout.unit.test.ts`, `apps/web/src/lib/bookings.unit.test.ts`,
  `apps/web/src/lib/db-errors.unit.test.ts`, `apps/web/src/lib/routes.unit.test.ts` (Vitest unit):
  Stripe parameters, idempotency key, messages, `/book` and `/trips` login redirect.
- `apps/web/src/app/book/[unitId]/actions.unit.test.ts`, `page.unit.test.ts`,
  `apps/web/src/app/trips/[bookingId]/page.unit.test.ts` (Vitest unit): the Pay flow and its
  failure paths, the URL never logged, page states, 404 for non-owners, flag off -> 404.
- `calendar-recheck.dom.test.tsx`, `hold-refresh.dom.test.tsx` (Vitest jsdom): the 10 s x 12 and
  5 s refresh timers.
- `apps/web/tests/integration/booking.integration.test.ts` (Vitest integration, local stack, fake
  Stripe): page -> hold -> recorded payment through real RLS and RPCs as a signed-in guest.
- `apps/guest-communication-agent/tests/tenant-agent/quote-tool.unit.test.ts`,
  `booking-link.unit.test.ts`, `prompt.unit.test.ts`, `agent-db.unit.test.ts` (Vitest unit): link
  only when flag on and bookable.

### Edge Cases

- Double press / browser retry with the same `client_request_id` (before and after the unit lock).
- Two guests, overlapping dates, same instant (23P01 friendly message).
- Back-to-back stays (check-out day free) for holds and blocked dates.
- Stale hold of the same unit expired inside the new hold; stale hold of another unit untouched.
- Hold created more than 60 s before Checkout (released, "too long").
- Stripe failure (released), `record_booking_checkout` failure (hold kept; Pay again records it).
- A payment already recorded with a different session id (23505).
- Season boundary total; non-divisible fee (truncation).
- Check-out exactly today + 90 (accepted) and today + 91 (refused), in the property's time zone.
- Unit with no feeds (fresh); feed never synced, stale (>30 min) or degraded (refused).
- Host's own login; guest without a guest row; unknown unit; another guest's booking id (404).
- `BOOKINGS_ENABLED` unset, `"false"`, `"1"` (all off; only `"true"` turns it on).
- Invalid query string on `/book` (plain message, no RPC).

## Acceptance Criteria

- With `BOOKINGS_ENABLED=true` and a ready test Connect account, `get_quote` ends with
  `<WEB_APP_URL>/book/<unit_id>?from=..&to=..&guests=..` and the "A link is not a reservation"
  sentence; the page shows the right total (also across a season boundary); "Pay" opens Stripe
  Checkout in test mode; the nights show as busy on `/stay/[unitId]` for another guest at once.
- Concurrent overlapping "Pay": one Checkout, the other sees "Someone has just reserved some of
  these nights. Please pick other dates."
- A double press creates one booking, one payment row and one Checkout session (same idempotency
  key).
- Tenant without a ready Connect account, stale or degraded calendar, the host's own login, and a
  stay ending more than 90 days ahead are refused with a plain sentence.
- After 36 minutes without payment, the nights can be held again (expired inside the next hold).
- With `BOOKINGS_ENABLED=false` (or unset) `/book` and `/trips` are 404 and the agent's quote and
  prompt are unchanged.
- `payment` has RLS, the five named UNIQUEs, the immutable `tenant_id` trigger and isolation tests.
- `sync_blocked_dates` keeps every behaviour and grant and serializes with a hold on the unit row.
- No service role key in `apps/web/src`; Stripe only through `stripeClient` (test keys only); no
  session URL, Stripe key or feed URL logged; no em-dash anywhere.
- Typecheck, lint, format, knip, unit and integration tests, pgTAP and builds pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types of both changed apps.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint, including the `@/` import rule.
- `yarn prettier --check .` - formatting of code, SQL-adjacent docs and the spec.
- `yarn knip` - no unused exports or files from the new modules.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit, dom, integration tests and the offline eval smoke test.
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps build without env.
- `yarn supabase start` - local stack for the database tests (idempotent).
- `yarn supabase db reset` - applies the new migration from scratch on the local database.
- `yarn supabase test db` - every pgTAP file, including `booking_hold.test.sql` and `booking_hold_concurrent.test.sql`.
- `yarn check:em-dash` - no U+2014 in any tracked file (to search manually, use `grep -nP "\x{2014}"` on single files).

## Notes

- No new dependency: `stripe`, `inngest` and `@testing-library/react` are already in `apps/web`.
- Paid eval run (not part of the test phase, costs money; run once by hand after the change,
  per the issue and D10): only the availability and quote cases plus the new one, for example
  `yarn workspace guest-communication-agent eval --case availability-three-night-total --case availability-quote-booking-link ...`
  listing every `availability-*` case id from `evals/tenant-agent/cases/availability.ts`. No full
  suite run.
- `private.platform_fee_bps()` returns 0 until the fee is decided (README open question); changing
  it later is one `create or replace` in a new migration. Existing bookings keep their snapshot.
- The 90 day limit (`too_far_ahead_for_booking`) waits on Stripe's fund holding limit for separate
  charges and transfers; quotes keep 365 days.
- `create_booking_hold` locks the unit row `for update`, which briefly also blocks foreign key
  inserts that reference that unit (conversation, blocked_date of another feed); the transaction
  is short, so this is accepted and documented.
- M4.4 (webhook) sets `payment.status = 'paid'`, `stripe_payment_intent_id`, `stripe_charge_id`
  and confirms the booking; M4.5 adds the sweeper and refunds. The flag stays off until M4.4.
- Commits: `feat(db): ...` for the migration and pgTAP, `feat(web): ...`,
  `feat(guest-communication-agent): ...`, `docs: ...`; no `Co-Authored-By` line.
