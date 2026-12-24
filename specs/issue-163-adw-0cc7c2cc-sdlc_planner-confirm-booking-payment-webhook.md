# Feature: M4.4 Payment webhook: confirm the booking, emails, host and guest lists

## Metadata

issue_number: `163`
adw_id: `0cc7c2cc`
issue_json: `{"number":163,"title":"M4.4 Payment webhook: confirm the booking, emails, host and guest lists"}` (full body in GitHub issue #163)

## Feature Description

When Stripe reports that a booking's Checkout session (mode `payment`) is paid, the booking moves
from `hold` to `confirmed` exactly once, in one database transaction with the payment row, the
booking log (`booking_event`) and the two confirmation emails (outbox rows). The webhook is
verified in `apps/web` (no service role) and handed to Inngest; an agent job
(`stripe-booking-event`) reads the charge id from Stripe and applies the event with the service
role through `public.apply_booking_payment_event`. A redelivered or retried event is a
`duplicate` and changes nothing; an amount or currency mismatch never confirms; a paid event for
an expired or cancelled booking is recorded as `payment_after_expiry` and nothing else happens
(M4.5 handles it). The outbox worker sends "Your stay at <unit> is confirmed" to the guest and
"New booking: <unit>, <dates>" to every member of the tenant. Hosts get a read-only
`/dashboard/bookings` list, guests get `/trips` ("My trips" in the account menu), and the trip
page shows "Confirmed". After this slice a guest can pay in Stripe test mode and get a confirmed
booking end to end. `BOOKINGS_ENABLED` stays off until M4.5.

## User Story

As a guest who paid for a stay (and as the host who owns the unit)
I want the booking to be confirmed automatically, once, with a confirmation email and a list of my trips (or of my tenant's bookings)
So that I know the stay is mine, the dates are blocked for everyone else, and nobody is charged or emailed twice

## Problem Statement

- `/api/stripe/webhook` answers every `checkout.session.completed` in `payment` mode with 200
  `ignored` (`normalizeStripeEvent` returns null when `session.mode !== 'subscription'`), so a
  paid booking stays a `hold` until it expires and the nights are released.
- Stripe delivers webhooks at least once and in any order; without an idempotent consumer a
  booking could be confirmed twice or the guest could get two confirmation emails.
- There is no place where the host sees bookings or the guest sees their trips.

## Solution Statement

- One new migration (`booking_payment_confirm`):
  - extends `stripe_event_outcome_check` with `confirmed`, `already_confirmed`,
    `payment_after_expiry`, `unknown_booking` (keeping every existing outcome);
  - extends `outbox_kind_check` with `guest_booking_confirmed` and `host_new_booking` (keeping
    the four existing kinds);
  - adds `private.confirm_booking_payment(booking_id, payment_intent_id, charge_id)` (steps 4 to 8
    of the issue, shared later by the M4.5 sweeper) and
    `public.apply_booking_payment_event(...)` (steps 1 to 3 and 9), service role only, lock order
    `stripe_event` insert, then booking row, then payment row;
  - adds the email reader `public.outbox_booking_email(booking_id)` (service role only),
    `public.booking_guest_names(booking_ids uuid[])` (members, caller's tenant only) and
    `public.guest_trips()` (the caller's own bookings with unit names, because guests cannot read
    `property_unit` through RLS).
- `apps/web`: a second, separate normalizer `normalizeBookingPaymentEvent` and a second Inngest
  event `booking/stripe-event.received` (id `stripe-booking-<evt_id>`), dispatched by
  `handleStripeWebhook` after the unchanged billing normalizer. The billing path, its normalizer,
  its types and its tests stay byte-for-byte the same.
- `apps/guest-communication-agent`: `src/bookings/events.ts` (zod schema) and
  `src/bookings/stripe-booking-event.ts` (job with `concurrency { limit: 1, key:
event.data.booking_id }`, `step.run("charge")` and `step.run("apply")`), registered in the
  Inngest route; two outbox kinds with their email builders and the `booking_gone` /
  `booking_not_confirmed` skip reasons.
- `apps/web` lists: `/dashboard/bookings` (members, RLS on `booking` + `booking_guest_names`),
  `/trips` (guests, `guest_trips`), "Bookings" dashboard nav link and "My trips" account menu
  item, both only while `BOOKINGS_ENABLED` is on, like `/trips/[bookingId]`.

## Relevant Files

Use these files to implement the feature:

- `README.md`, `AGENTS.md`, `.adw/project.md` - repository conventions, commands, protected actions.
- `docs/design/multi-tenant.md` - D2 (UNIQUEs), D4 (service role only in the agent; M2.4 webhook decision), D5 (webhook block, booking statuses), D6 (outbox and `dedupe_key`). D5 is updated by this slice.
- `docs/conditional-docs.md` - documentation index; gets the new/updated entries.
- `supabase/migrations/20261218003505_booking_ical_export.sql` - `booking`, `booking_event` (types `paid`, `payment_after_expiry`, `payment_failed` already allowed; append-only trigger; `booking_check_status_move`), RLS policies `booking_select_member` / `booking_select_guest`.
- `supabase/migrations/20261218020029_booking_hold_checkout.sql` - `payment` table (UNIQUE `payment_stripe_checkout_session_id_key`, `payment_booking_id_key`, `payment_stripe_payment_intent_id_key`), `create_booking_hold`, `record_booking_checkout`, `guest_booking` (model for `guest_trips`).
- `supabase/migrations/20261216113459_stripe_billing_subscription.sql` - `stripe_event` table.
- `supabase/migrations/20261218011712_stripe_connect_account.sql` - latest `stripe_event_outcome_check` (`applied`, `stale`, `unknown_customer`, `ignored`, `unknown_account`) and `apply_stripe_account_state` (model for the `stripe_event` insert / `duplicate` / `processed_at` pattern).
- `supabase/migrations/20261216194421_ical_import_sync.sql` - latest `outbox_kind_check` and `outbox_ical_feed_failing_email` (model for the email reader).
- `supabase/migrations/20261215164115_outbox_notifications.sql` - `outbox` table, `outbox_dedupe_key_key`.
- `supabase/migrations/20261210140106_tenant_core_schema.sql` - `property.address`, `property_unit.check_in_time` / `check_out_time`.
- `supabase/tests/00000-test-helpers.sql`, `supabase/tests/booking_hold.test.sql` - `tests.seed_two_tenants()`, the booking fixture and the `tests.local_day` helper to copy.
- `supabase/tests/booking_hold_concurrent.test.sql`, `supabase/tests/stripe_event_concurrent.test.sql` - dblink pattern (connection string, `wait_for_lock`, committed fixture, cleanup by tenant delete).
- `supabase/app_docs/booking-schema.md` - booking schema doc; gets the new functions and the lock order.
- `apps/web/AGENTS.md` - web rules (no service role, `routes.ts`, `failOnDbError`, `isUuid`, `@/` imports, `*.dom.test.tsx`).
- `apps/web/src/lib/stripe-webhook.ts` - `normalizeStripeEvent` (unchanged) and `handleStripeWebhook` (gains the booking dispatch).
- `apps/web/src/lib/stripe-webhook.unit.test.ts`, `apps/web/src/app/api/stripe/webhook/route.unit.test.ts` - existing tests that must still pass unchanged; new cases are added beside them.
- `apps/web/src/app/api/stripe/webhook/route.ts` - passes the booking sender.
- `apps/web/src/lib/billing-events.ts` - model for `booking-events.ts`.
- `apps/web/src/lib/booking-checkout.ts` - the session sets `metadata.booking_id`, `client_reference_id`, `payment_intent_data.metadata.booking_id`.
- `apps/web/src/lib/bookings.ts` - `formatStayDate`, `parseGuestBooking`, `tripView`; status texts.
- `apps/web/src/lib/routes.ts` (+ `routes.unit.test.ts`) - account menu items and dashboard paths.
- `apps/web/src/lib/env.ts` - `bookingsEnabled()`.
- `apps/web/src/lib/unit-display.ts` - `formatPrice`.
- `apps/web/src/app/dashboard/layout.tsx` - dashboard nav.
- `apps/web/src/app/account-menu.tsx`, `apps/web/src/app/layout.tsx` - account menu wiring.
- `apps/web/src/app/chats/page.tsx`, `apps/web/src/app/dashboard/inbox/page.tsx` - list page patterns (login redirect, membership handling, `failOnDbError`).
- `apps/web/src/app/trips/[bookingId]/page.tsx` (+ `page.unit.test.ts`) - trip page (already maps `confirmed` to "Confirmed"); `fakeSupabase` test pattern.
- `apps/web/app_docs/guest-booking.md`, `apps/web/app_docs/host-billing.md` - docs to update.
- `apps/guest-communication-agent/AGENTS.md` - agent conventions (comments, integration test skip rules).
- `apps/guest-communication-agent/src/billing/events.ts`, `src/billing/stripe-billing-event.ts` - model for the job (pure function + RPC wrapper + `createFunction`).
- `apps/guest-communication-agent/src/connect/stripe-connect-account.ts` - model for a job with a Stripe read step and an apply step.
- `apps/guest-communication-agent/src/stripe/client.ts` - `agentStripe()` test-key guard.
- `apps/guest-communication-agent/src/app/api/inngest/route.ts` - function registration.
- `apps/guest-communication-agent/src/outbox/process-outbox.ts`, `emails.ts`, `outbox-db.ts`, `outbox-worker.ts` - outbox kinds, builders, context loaders, live deps.
- `apps/guest-communication-agent/src/tenant-agent/prompt.ts` - `formatPrice(cents, currency)` to reuse in emails.
- `apps/guest-communication-agent/tests/billing/stripe-billing-event.unit.test.ts`, `tests/billing/stripe-billing-event.integration.test.ts`, `tests/connect/*.test.ts` - test patterns.
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts`, `tests/outbox/process-outbox.unit.test.ts` - extended.
- `apps/guest-communication-agent/tests/tenant-agent/fixture-tenant.ts`, `local-stack.ts`, `tests/outbox/local-service-stack.ts` - integration fixture and skip probes.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md` - kinds table to update.

### New Files

- `supabase/migrations/<timestamp>_booking_payment_confirm.sql` - created with `yarn supabase migration new booking_payment_confirm`.
- `supabase/tests/booking_payment.test.sql` - pgTAP: apply function outcomes, outbox rows, grants, `outbox_booking_email`, `booking_guest_names`, `guest_trips` isolation.
- `supabase/tests/booking_payment_concurrent.test.sql` - pgTAP with dblink: two event ids for the same paid session at once.
- `apps/web/src/lib/booking-events.ts` - `BOOKING_STRIPE_EVENT`, `bookingStripeEventId`, `BookingStripeEventData`, `SendBookingEvent`, `sendBookingEvent`.
- `apps/web/src/lib/booking-lists.ts` (+ `booking-lists.unit.test.ts`) - row shapes, parsers and status labels of the two lists.
- `apps/web/src/app/dashboard/bookings/page.tsx` (+ `page.unit.test.ts`) - the host list.
- `apps/web/src/app/trips/page.tsx` (+ `page.unit.test.ts`) - the guest list.
- `apps/guest-communication-agent/src/bookings/events.ts` - event name and zod schema.
- `apps/guest-communication-agent/src/bookings/stripe-booking-event.ts` - the job.
- `apps/guest-communication-agent/tests/bookings/stripe-booking-event.unit.test.ts` - job unit tests.
- `apps/guest-communication-agent/tests/bookings/stripe-booking-event.integration.test.ts` - job against the local stack with a mocked Stripe read.

## Implementation Plan

### Phase 1: Foundation

The database: the migration with the constraint extensions, the confirmation path, the email
reader and the two list readers, plus their pgTAP tests (single and concurrent). Everything else
calls these functions, so they land and pass first.

### Phase 2: Core Implementation

The webhook branch in `apps/web` (normalizer, event sender, handler dispatch) and the agent job
`stripe-booking-event` (validation, charge read, apply, outcome logging), then the two outbox
kinds (context loader, builders, plan functions, live deps).

### Phase 3: Integration

Register the job in the agent's Inngest route; add `/dashboard/bookings`, `/trips`, the nav link
and the "My trips" menu item behind `BOOKINGS_ENABLED`; update the docs and the documentation
index; run the full validation.

## Step by Step Tasks

IMPORTANT: Execute every step in order, top to bottom.

### 1. Read the context

- Read `docs/design/multi-tenant.md` D2, D4 (M2.4 decision), D5, D6; `supabase/app_docs/booking-schema.md`; `apps/web/app_docs/host-billing.md`; `apps/web/app_docs/guest-booking.md`; `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`; both apps' `AGENTS.md`.

### 2. Create the migration file

- `yarn supabase migration new booking_payment_confirm`. Never edit an existing migration.
- Header comment listing the sections below, the issue (#163) and the lock order. No em-dash characters anywhere.

### 3. Migration: constraint extensions

- `alter table public.stripe_event drop constraint stripe_event_outcome_check, add constraint stripe_event_outcome_check check (outcome in ('applied', 'stale', 'unknown_customer', 'ignored', 'unknown_account', 'confirmed', 'already_confirmed', 'payment_after_expiry', 'unknown_booking'))`. Update the table comment (now also written by `apply_booking_payment_event`, #163).
- `alter table public.outbox drop constraint outbox_kind_check, add constraint outbox_kind_check check (kind in ('host_new_question', 'guest_host_answer', 'host_quota_warning', 'host_ical_feed_failing', 'guest_booking_confirmed', 'host_new_booking'))`.

### 4. Migration: service role access to the private schema

- The local database shows `has_schema_privilege('service_role', 'private', 'usage') = false`, so a security invoker function run by the service role cannot call `private.confirm_booking_payment`. Add `grant usage on schema private to service_role;` with a comment: usage only lets the role name the schema; each private function still needs its own execute grant (the authenticated role has had usage since `20261210140108_tenant_core_rls.sql`). Before writing it, check with a pgTAP or `select` that no private function relied on the missing usage for safety (functions in `private` default to `EXECUTE` for `PUBLIC` unless revoked; list them with `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and has_function_privilege('service_role', p.oid, 'execute')` after the grant and confirm the service role, which already bypasses RLS and owns every write, may run each). Write the result in the migration comment.

### 5. Migration: `private.confirm_booking_payment`

- `create function private.confirm_booking_payment(p_booking_id uuid, p_payment_intent_id text, p_charge_id text) returns text language plpgsql volatile security invoker set search_path = ''`.
- Body (issue steps 4 to 8):
  1. `select * into v_booking from public.booking k where k.id = p_booking_id for update;` not found: `raise exception 'booking not found' using errcode = 'P0002'` (callers only reach it with a payment row whose foreign key guarantees the booking; this is defensive).
  2. `update public.payment p set status = 'paid', stripe_payment_intent_id = p_payment_intent_id, stripe_charge_id = p_charge_id, paid_at = now() where p.booking_id = v_booking.id and p.status = 'open' returning p.id into v_paid;` (`v_paid` is null when the payment was not open: already paid by an earlier event or the sweeper). A pi already on another payment raises 23505 `payment_stripe_payment_intent_id_key`; never caught.
  3. `v_booking.status = 'hold'`: `update public.booking k set status = 'confirmed', confirmed_at = now(), hold_expires_at = null where k.id = v_booking.id and k.status = 'hold'`; if found: insert `booking_event` `paid` with `{payment_intent_id, amount_cents, currency}` (ids and amounts only) and the two outbox rows: (`tenant_id`, `'guest_booking_confirmed'`, `{booking_id}`, `'booking-confirmed-' || id`) and (`tenant_id`, `'host_new_booking'`, `{booking_id}`, `'booking-host-new-' || id`), each `on conflict on constraint outbox_dedupe_key_key do nothing`. Return `confirmed`. This holds also when `hold_expires_at` has passed (the row still owns the nights under `booking_no_overlap`).
  4. `confirmed`: return `already_confirmed`.
  5. `expired` or `cancelled`: insert `booking_event` `payment_after_expiry` with `{payment_intent_id}` only when `v_paid` is not null (the payment moved open to paid in this call, so a second event or a later sweeper run does not log it twice); never change the booking status (the trigger would allow `expired -> confirmed`; that is M4.5). Return `payment_after_expiry`.
- `comment on function` (what it does, lock order: booking row, then payment row; shared by `apply_booking_payment_event` and the M4.5 sweeper; #163).
- `revoke all on function ... from public, anon, authenticated; grant execute ... to service_role;`.

### 6. Migration: `public.apply_booking_payment_event`

- Exact signature from the issue: `(event_id text, event_type text, event_created timestamptz, checkout_session_id text, booking_id uuid, payment_intent_id text, charge_id text, amount_total bigint, currency text) returns text`, `security invoker`, `set search_path = ''`, `#variable_conflict use_column`.
- Required arguments (`event_id`, `event_type`, `event_created`, `checkout_session_id`, `booking_id`, `payment_intent_id`, `amount_total`, `currency`) null: `raise ... using errcode = '22004'`. `charge_id` may be null.
- Steps (issue 1 to 3 and 9):
  1. `insert into public.stripe_event (event_id, type, stripe_object_id) values (event_id, event_type, checkout_session_id) on conflict on constraint stripe_event_pkey do nothing;` `if not found then return 'duplicate'; end if;` (`duplicate` is never stored, like the billing and Connect functions).
  2. `select * into v_payment from public.payment p where p.stripe_checkout_session_id = checkout_session_id;` none: `v_outcome := 'unknown_booking'`.
  3. `v_payment.booking_id <> booking_id or v_payment.amount_cents <> amount_total or v_payment.currency <> currency`: `v_outcome := 'unknown_booking'` and insert `booking_event` `payment_failed` on the payment's own booking (`v_payment.tenant_id`, `v_payment.booking_id`) with `{reason: 'mismatch', checkout_session_id}`. Never confirm.
  4. Otherwise `v_outcome := private.confirm_booking_payment(v_payment.booking_id, payment_intent_id, charge_id)`.
  5. `update public.stripe_event e set processed_at = now(), outcome = v_outcome where e.event_id = apply_booking_payment_event.event_id; return v_outcome;`
- `event_created` is validated (not null) and documented as the Stripe event time; it is not stored (the `stripe_event` table has no column for it and ordering does not matter: a paid session only moves forward).
- Comment; `revoke all ... from public, anon, authenticated; grant execute ... to service_role;`.

### 7. Migration: `public.outbox_booking_email(booking_id uuid)`

- `language sql stable security definer set search_path = ''`, model on `outbox_ical_feed_failing_email`.
- Returns one row: `booking_status text`, `guest_email text`, `guest_name text`, `host_recipients text[]` (distinct emails of every `tenant_member` of the booking's tenant, any role, `coalesce(..., '{}')`), `tenant_name text`, `unit_name text`, `property_address text`, `start_date date`, `end_date date`, `check_in_time time`, `check_out_time time`, `guests_count integer`, `total_cents bigint`, `currency text`, `booking_path text` (`'/trips/' || k.id`). No Stripe ids, no message text. No row when the booking is gone.
- `booking_status` is the one field beyond the issue's list: the worker needs it for `booking_not_confirmed` without a second query. Note it in the comment.
- Joins: `booking k` -> `guest g` -> `auth.users u` (guest email), `property_unit pu` on `(tenant_id, id)`, `property p` on `(tenant_id, id)`, `tenant t`.
- `revoke all ... from public, anon, authenticated; grant execute ... to service_role;`.

### 8. Migration: `public.booking_guest_names(booking_ids uuid[])`

- `returns table (booking_id uuid, guest_name text)`, `language sql stable security definer set search_path = ''`.
- `select k.id, g.name from public.booking k join public.guest g on g.id = k.guest_id where k.id = any(booking_guest_names.booking_ids) and k.tenant_id in (select private.member_tenant_ids())`. Names only, never an email; no row for another tenant's booking or an unknown id.
- `revoke all ... from public, anon; grant execute ... to authenticated;`.

### 9. Migration: `public.guest_trips()`

- Why: guests cannot select `property_unit` (only members and the agent can), so the list needs the unit name from a definer function, like `guest_booking`.
- `returns table (booking_id uuid, unit_name text, status text, start_date date, end_date date, nights integer, guests_count integer, total_cents bigint, currency text, hold_expires_at timestamptz, payment_status text, created_at timestamptz)`, `language sql stable security definer set search_path = ''`, same joins as `guest_booking`, `where k.guest_id = private.current_guest_id()`, `order by k.start_date desc, k.created_at desc`, `limit 200`. Never a Stripe id.
- `revoke all ... from public, anon; grant execute ... to authenticated;`.

### 10. pgTAP `supabase/tests/booking_payment.test.sql`

- Fixture copied from `booking_hold.test.sql` (`tests.seed_two_tenants()`, `tests.local_day`), bookings inserted as `postgres` directly (status `hold` with `hold_expires_at`, nightly array of the right length), payments with `cs_test_*` ids, `amount_cents = total_cents`, uppercase currency. Calls run under `set local role service_role`.
- Cases (one `select plan(N)` with the final count):
  - hold to confirmed: outcome `confirmed`; booking `confirmed`, `confirmed_at` set, `hold_expires_at` null; payment `paid`, pi, charge and `paid_at` set; exactly one `booking_event` `paid`; exactly two outbox rows with kinds `guest_booking_confirmed` / `host_new_booking`, dedupe keys `booking-confirmed-<id>` / `booking-host-new-<id>`, payload `{booking_id}`, the booking's `tenant_id`; `stripe_event` row with `outcome = 'confirmed'` and `processed_at` set.
  - duplicate: the same event id again returns `duplicate`, still one `paid` event, two outbox rows, one `stripe_event` row.
  - already_confirmed: a second event id for the same session returns `already_confirmed`; no new event or outbox row; `stripe_event.outcome = 'already_confirmed'`.
  - unknown session: `unknown_booking`, nothing else written apart from the `stripe_event` row.
  - mismatch, three variants (other `booking_id`, other amount, other currency): `unknown_booking`, booking stays `hold`, payment stays `open`, one `booking_event` `payment_failed` with `data->>'reason' = 'mismatch'` per variant.
  - a hold past `hold_expires_at` (status still `hold`, `hold_expires_at = now() - interval '1 minute'`): `confirmed`.
  - expired and cancelled bookings: `payment_after_expiry`; status unchanged; payment `paid`; one `payment_after_expiry` event with `data->>'payment_intent_id'`; a second event id for the same session writes no second `payment_after_expiry` event.
  - outbox `dedupe_key` UNIQUE: a direct insert of a second `booking-confirmed-<id>` row raises `23505` (`throws_ok`).
  - `private.confirm_booking_payment` called directly by the service role on a fresh hold returns `confirmed` (the sweeper path).
  - grants: `has_function_privilege` false for `anon` and `authenticated` on `apply_booking_payment_event`, `private.confirm_booking_payment`, `outbox_booking_email`; `throws_ok` 42501 when an authenticated owner calls `apply_booking_payment_event`.
  - `outbox_booking_email`: returns the guest's email and name, all members' emails of the booking's tenant and none of tenant B's, unit, address, dates, times, guests, total, currency, `/trips/<id>`, status; no row for an unknown id.
  - `booking_guest_names`: owner A gets the names of A's bookings and nothing for a B booking id; owner B gets nothing for A's ids; the guest gets nothing; `anon` has no execute.
  - `guest_trips`: the guest sees only their own bookings with unit names; owner A (no guest row) gets no rows; another guest gets none of them.
- `select * from finish(); rollback;`.

### 11. pgTAP `supabase/tests/booking_payment_concurrent.test.sql`

- Copy the dblink scaffolding and the LANDMINE header from `booking_hold_concurrent.test.sql` (connection string from `DBLINK_*`, `pg_temp.wait_for_lock`, a committed fixture through a `setup` connection, cleanup at the start and the end by deleting the fixture tenant so `booking_event` rows go by cascade, and the fixture guest/user after it).
- Fixture: its own tenant (fixed uuid), property, unit, guest user + guest row, one `hold` booking and one `open` payment `cs_race_<...>`.
- `holder` (service role) begins, calls `apply_booking_payment_event('evt_race_a', ...)` and keeps the transaction open (booking row locked). `racer` (service role) `dblink_send_query` with `'evt_race_b'` for the same session; `wait_for_lock(racer_pid)`; `holder` commits; read the racer's result.
- Assert: `{confirmed, already_confirmed}` as a set (holder `confirmed`, racer `already_confirmed`); booking `confirmed`; exactly one `paid` event; exactly two outbox rows; both `stripe_event` rows processed with those outcomes.
- Disconnect, clean up, `finish()`, `rollback`.

### 12. Run the database tests

- `yarn supabase start`, `yarn supabase db reset`, `yarn supabase test db`. Fix until every file passes, including the existing `outbox*.test.sql`, `stripe_*.test.sql` and `booking*.test.sql`.

### 13. Web: `src/lib/booking-events.ts`

- Model on `billing-events.ts`, with the LANDMINE comment pointing at `apps/guest-communication-agent/src/bookings/events.ts`.
- `BOOKING_STRIPE_EVENT = "booking/stripe-event.received"`; `bookingStripeEventId(eventId) => \`stripe-booking-${eventId}\``.
- `BookingStripeEventData = { event_id: string; type: "checkout.session.completed"; created: string; checkout_session_id: string; booking_id: string; payment_intent_id: string; amount_total: number; currency: string }`.
- `BookingStripeEvent`, `SendBookingEvent`, `sendBookingEvent` (new `Inngest({ id: "host-issebya-web" })` per call).

### 14. Web: the normalizer and the handler

- In `src/lib/stripe-webhook.ts` leave `normalizeStripeEvent` and its return type exactly as they are (its tests stay unchanged; the payment-mode case keeps returning null there).
- Add `normalizeBookingPaymentEvent(event: Stripe.Event): { data: BookingStripeEventData } | { ignore: "unpaid" } | null`:
  - only `checkout.session.completed` with `session.mode === "payment"`;
  - `session.metadata?.booking_id` must be a UUID (`isUuid`), else null;
  - `payment_status !== "paid"`: `{ ignore: "unpaid" }`;
  - `payment_intent` id (`idOf(session.payment_intent)`), `amount_total` (integer) and `currency` must be present, else null;
  - `currency` uppercased (`session.currency.toUpperCase()`: Stripe sends lowercase, `payment.currency` is `^[A-Z]{3}$`); `created` ISO from `event.created`; `checkout_session_id = session.id`.
- `handleStripeWebhook` gains an optional `sendBooking?: SendBookingEvent` (default `sendBookingEvent`) so existing calls and tests compile unchanged. After the signature check: billing data first (unchanged path); otherwise the booking result: `{ ignore: "unpaid" }` logs `console.warn("[stripe-webhook] booking checkout completed but not paid", { event_id, checkout_session_id })` and answers 200 `ignored`; data sends `{ id: bookingStripeEventId(event.id), name: BOOKING_STRIPE_EVENT, data }`, a send failure logs the event id and error name and answers 500 `retry`; null answers 200 `ignored` (`checkout.session.expired` in payment mode included). Never log the session URL or the payload.
- `src/app/api/stripe/webhook/route.ts`: pass `sendBooking: sendBookingEvent`.

### 15. Web: webhook tests

- `src/lib/stripe-webhook.unit.test.ts`: add a `paymentCompleted(...)` fixture beside `checkoutCompleted` and new cases only (existing cases untouched): a paid payment-mode session sends once with id `stripe-booking-<evt>` and the exact data (uppercase currency, pi id); the billing sender is not called for it and the booking sender is not called for a subscription checkout; a missing `booking_id`, a non-UUID `booking_id` and a missing pi are ignored (200, no send); an unpaid session is ignored and logged; a booking send failure answers 500; `checkout.session.expired` in payment mode is ignored; a redelivery keeps the same Inngest id; the subscription normalizer still returns null for a payment-mode session.
- `src/app/api/stripe/webhook/route.unit.test.ts`: mock `@/lib/booking-events` (`sendBookingEvent`), add "hands a signed paid booking checkout to the booking job" and "answers 500 when the booking send fails".

### 16. Agent: `src/bookings/events.ts`

- LANDMINE comment pointing at `apps/web/src/lib/booking-events.ts`.
- `BOOKING_STRIPE_EVENT`, `bookingStripeEventDataSchema = z.object({ event_id: z.string().startsWith("evt_"), type: z.literal("checkout.session.completed"), created: z.iso.datetime(), checkout_session_id: z.string().startsWith("cs_"), booking_id: z.guid(), payment_intent_id: z.string().startsWith("pi_"), amount_total: z.number().int().nonnegative(), currency: z.string().regex(/^[A-Z]{3}$/) })`.

### 17. Agent: `src/bookings/stripe-booking-event.ts`

- Header comment: what the job does (#163, D4, D5), service role because Stripe-driven writes are cross-tenant system jobs.
- `export type BookingPaymentOutcome = "duplicate" | "confirmed" | "already_confirmed" | "payment_after_expiry" | "unknown_booking"`.
- `ApplyBookingPaymentEventArgs` (the named parameters of the SQL function, `charge_id: string | null`).
- `applyBookingPaymentEvent({ data, retrieveChargeId, apply, log = defaultLog, warn = defaultWarn })`: `safeParse`, invalid: `throw new NonRetriableError("[bookings] invalid booking/stripe-event.received data")`; `chargeId = await retrieveChargeId(payment_intent_id)`; `outcome = await apply({...})`; log `[bookings] stripe booking event <outcome>` with `{ event_id, booking_id, checkout_session_id }`, through `warn` for `unknown_booking` and `payment_after_expiry`, through `log` (info) for the others. Return the outcome.
- `retrieveLatestChargeId(paymentIntentId)`: `agentStripe().paymentIntents.retrieve(id, { expand: ["latest_charge"] })`, return `typeof latest_charge === "string" ? latest_charge : latest_charge?.id ?? null`. Stripe errors propagate (Inngest retries the step).
- `applyBookingPaymentEventRpc(client, args)`: `client.rpc("apply_booking_payment_event", args)`, throw on error (message only) or on an unknown return value, like `applyStripeEventRpc`.
- `export const STRIPE_BOOKING_CONCURRENCY = { limit: 1, key: "event.data.booking_id" }`.
- `stripeBookingEventFunction = inngest.createFunction({ id: "stripe-booking-event", triggers: [{ event: BOOKING_STRIPE_EVENT }], concurrency: STRIPE_BOOKING_CONCURRENCY }, async ({ event, step }) => applyBookingPaymentEvent({ data: event.data, retrieveChargeId: (id) => step.run("charge", () => retrieveLatestChargeId(id)), apply: (args) => step.run("apply", () => applyBookingPaymentEventRpc(createAdminClient(), args)) }))`.
- Register `stripeBookingEventFunction` in `src/app/api/inngest/route.ts`.

### 18. Agent: job unit tests `tests/bookings/stripe-booking-event.unit.test.ts`

- Model on `tests/billing/stripe-billing-event.unit.test.ts`.
- Invalid data (missing fields, bad `booking_id`, lowercase currency, non-integer amount, `cs_`/`pi_`/`evt_` prefixes) throws `NonRetriableError` and calls neither Stripe nor the database.
- Valid data: `retrieveChargeId` called with the pi id; `apply` receives the exact named args with the charge id (and `null` when the intent has no charge).
- A Stripe error and a database error propagate (retriable, not `NonRetriableError`).
- Each outcome is returned; `unknown_booking` and `payment_after_expiry` go to `warn` with booking id and event id, the others to `log`; the logged fields hold no Stripe secret or URL.
- `applyBookingPaymentEventRpc`: error and unknown return value throw; a valid string passes.
- `STRIPE_BOOKING_CONCURRENCY` equals `{ limit: 1, key: "event.data.booking_id" }`.
- `retrieveLatestChargeId` with `vi.mock("@/stripe/client")`: string and expanded object `latest_charge` both give the id, null gives null; never the real Stripe API.

### 19. Agent: outbox kinds

- `src/outbox/emails.ts`: `BookingEmailContext` (`bookingStatus`, `guestEmail`, `guestName`, `hostRecipients`, `tenantName`, `unitName`, `propertyAddress`, `startDate`, `endDate`, `checkInTime`, `checkOutTime`, `guestsCount`, `totalCents`, `currency`, `bookingPath`).
  - A date helper formatting an ISO calendar date with `timeZone: "UTC"` (no shift, like web `formatStayDate`), times `slice(0, 5)`, money through `formatPrice` from `@/tenant-agent/prompt` (display only; no arithmetic on money).
  - `guestBookingConfirmedEmail(ctx, webAppUrl)`: to `[guestEmail]`, subject `Your stay at ${unitName} is confirmed`, check-in date and time, check-out date and time (times omitted when null), guests, total, address (omitted when null), link `${baseUrl}${bookingPath}`. HTML through `htmlPage` (escaped).
  - `hostNewBookingEmail(ctx, webAppUrl)`: to `hostRecipients`, subject `New booking: ${unitName}, ${start} to ${end}`, dates, guests, total, guest name when present, link `${baseUrl}/dashboard/bookings`.
- `src/outbox/outbox-db.ts`: `bookingEmailContext(bookingId)` calling `outbox_booking_email` with the admin client, mapping snake_case to the context, null when no row, throwing on error.
- `src/outbox/process-outbox.ts`: `bookingContext` in `OutboxDeps`; `planGuestBookingConfirmed` and `planHostNewBooking`: payload without `booking_id` fails; no context: skip `booking_gone`; `bookingStatus !== "confirmed"`: skip `booking_not_confirmed`; no recipient: skip `no_recipients`; else the email. Add both kinds to `planFor`.
- `src/outbox/outbox-worker.ts`: `bookingContext: bookingEmailContext` in `liveOutboxDeps`.

### 20. Agent: outbox tests

- `tests/outbox/emails.unit.test.ts`: both builders: subject text, cents formatting (`40002` EUR gives `€400.02`; a whole amount; another currency), dates not shifted, times present and absent, link targets, HTML escaping of the unit name, no `cs_`/`pi_`/`ch_`/`evt_` in subject, text or HTML.
- `tests/outbox/process-outbox.unit.test.ts`: add `bookingContext` to the fake deps; for each new kind: sent with the right recipients, `booking_gone`, `booking_not_confirmed` (status `cancelled`), `no_recipients`, missing payload `booking_id` fails.

### 21. Agent: integration test `tests/bookings/stripe-booking-event.integration.test.ts`

- Skip rules and admin client exactly like `tests/billing/stripe-billing-event.integration.test.ts` (`localAgentStack`, `localServiceStack`).
- `beforeAll`: `createFixtureTenant`; create a guest user with `admin.auth.admin.createUser` (random email on a local test domain) and its `guest` row; insert a `hold` booking on the fixture unit (dates far enough ahead, nightly array matching the nights) and an `open` payment with a random `cs_it_<run>`.
- Run `applyBookingPaymentEvent` with a mocked `retrieveChargeId` (returns `ch_it_<run>`, never Stripe) and the real `applyBookingPaymentEventRpc`: `confirmed`; booking confirmed; payment paid with pi and charge; two outbox rows with the expected dedupe keys; `outbox_booking_email` returns the guest email and the owner's email. The same event again: `duplicate`, still two outbox rows. A second event id: `already_confirmed`. A mismatching amount on a second fixture booking: `unknown_booking`, booking still `hold`.
- `afterAll`: delete the `stripe_event` rows of this run, then the fixture tenant (cascades booking, payment, events, outbox), then the guest user; assert no leftovers.

### 22. Web: list helpers `src/lib/booking-lists.ts`

- `BOOKING_STATUS_TEXT: Record<string, string> = { hold: "Waiting for payment", confirmed: "Confirmed", expired: "Expired", cancelled: "Cancelled" }` and `bookingStatusText(status)`.
- `HostBookingRow` (id, status, start_date, end_date, guests_count, total_cents, currency, unit name) and `parseHostBookings(data)`; `GuestTripRow` and `parseGuestTrips(data)` (reject malformed rows like `parseGuestBooking`).
- `loadHostBookings(supabase)`: `from("booking").select("id, status, start_date, end_date, guests_count, total_cents, currency, property_unit!booking_unit_fkey(name)").order("start_date", { ascending: false }).limit(100)` (RLS decides the tenant; no tenant filter), then `rpc("booking_guest_names", { booking_ids })` and merge names (missing name shows "Guest").
- `loadGuestTrips(supabase)`: `rpc("guest_trips")`.
- Nothing here imports `next/*`.
- `src/lib/booking-lists.unit.test.ts`: status texts, parsers drop malformed rows, names merged by id.

### 23. Web: routes, nav and account menu

- `src/lib/routes.ts`: `export const bookingsPath = "/dashboard/bookings"; export const tripsPath = "/trips";`; `accountMenuItems({ isMember, hasGuest, bookingsEnabled = false })` adds `{ label: "My trips", href: tripsPath }` after "My chats" when `hasGuest && bookingsEnabled` (the optional parameter keeps existing callers and tests valid).
- `src/lib/routes.unit.test.ts`: "My trips" present only with a guest row and the flag on.
- `src/app/layout.tsx` / `src/app/account-menu.tsx`: pass `bookingsEnabled: bookingsEnabled()` where `accountMenuItems` is called.
- `src/app/dashboard/layout.tsx`: a `Bookings` link to `bookingsPath` for every member when `bookingsEnabled()`.

### 24. Web: `/dashboard/bookings`

- `src/app/dashboard/bookings/page.tsx`: `notFound()` while `bookingsEnabled()` is false; no user: redirect to `/login?next=/dashboard/bookings`; no membership: redirect to `hostHomePath(0)` (same as the inbox page); load with `loadHostBookings`, errors through `failOnDbError`. Render `<h1>Bookings</h1>`, "No bookings yet." when empty, else a table: unit, check-in, check-out (`formatStayDate`), guests, total (`formatPrice`), status text, guest name. Read only: no forms, no links to Stripe.
- `src/app/dashboard/bookings/page.unit.test.ts` (fakeSupabase pattern from the trip page test): 404 with the flag off and no database call; login redirect without a user; non-member redirected and `booking` never queried; a member sees rows with guest names, "Waiting for payment" for a hold and "Confirmed" for a confirmed booking; the page never renders `cs_`/`pi_`/`acct_`.

### 25. Web: `/trips`

- `src/app/trips/page.tsx`: `notFound()` while the flag is off; no user: redirect to `/login?next=/trips`; `rpc("guest_trips")` through `failOnDbError`; `<h1>My trips</h1>`, "No trips yet." when empty, else a list of links to `/trips/<booking_id>` with unit name, dates and status text (`tripView` is for the single page; the list uses `bookingStatusText`).
- `src/app/trips/page.unit.test.ts`: flag off 404; login redirect; rows link to `/trips/<id>` with the status text; empty state; a member without a guest row gets the empty state (the RPC returns nothing); no Stripe id rendered.
- `src/app/trips/[bookingId]/page.unit.test.ts`: add one case asserting a confirmed booking with `payment_status: "paid"` shows "Confirmed" together with the dates, guests and total, and no "Pay now".

### 26. Browser review (no E2E suite)

- The profile's Tests section says E2E: none; `web` is reviewed from the diff, the plan and the test output, and ADW never starts its dev server. No spec or journey is added: the pages are covered by the unit tests above and the database by pgTAP.
- For a later manual or E2E review with `BOOKINGS_ENABLED=true`: `/dashboard/bookings` (desktop 1280x800) shows the tenant's bookings with "Waiting for payment" for holds; `/trips` (mobile 390x844) lists the guest's bookings linking to `/trips/<id>`; `/trips/<id>` after payment says "Confirmed".

### 27. Documentation

- `apps/web/app_docs/guest-booking.md`: the webhook branch (payment mode, `metadata.booking_id`, unpaid ignored, `stripe-booking-<evt>`), the agent job, the outcomes table, the lists and "My trips", manual steps: `stripe listen --forward-to localhost:3011/api/stripe/webhook`, pay with 4242 4242 4242 4242, check Mailpit (54534), then `stripe events resend <evt_id>` gives `duplicate` and no second email. Test mode only.
- `apps/web/app_docs/host-billing.md`: the route now has two branches; billing behaviour, its normalizer and its tests unchanged.
- `apps/guest-communication-agent/app_docs/outbox-email-notifications.md`: kinds table rows for `guest_booking_confirmed` and `host_new_booking`, dedupe keys `booking-confirmed-<booking_id>` / `booking-host-new-<booking_id>`, skip reasons `booking_gone`, `booking_not_confirmed`, `no_recipients`, the reader `outbox_booking_email`.
- `supabase/app_docs/booking-schema.md`: `apply_booking_payment_event` (steps and outcomes), `private.confirm_booking_payment` (shared with the M4.5 sweeper), lock order (`stripe_event` insert, booking row, payment row), `booking_guest_names`, `guest_trips`, `outbox_booking_email`, the private-schema usage grant to the service role.
- `docs/design/multi-tenant.md` D5: the webhook goes through Inngest (M2.4 decision) to `stripe-booking-event`, the amount and currency check, the dedupe key names.
- `docs/conditional-docs.md`: extend the conditions of the `guest-booking.md`, `host-billing.md`, `outbox-email-notifications.md` and `booking-schema.md` entries (e.g. "When changing `apply_booking_payment_event`, `confirm_booking_payment` or the `stripe-booking-event` job", "When changing `/dashboard/bookings` or `/trips`", "When changing the booking confirmation emails").

### 28. Validation

- Run every command in `Validation Commands` and fix any failure. Run `yarn check:em-dash` last.

## Testing Strategy

### Unit Tests

- Web: `normalizeBookingPaymentEvent` and `handleStripeWebhook` booking dispatch (payment branch, missing / bad `booking_id`, missing pi, unpaid, expired session, send failure 500, redelivery id), the route with the booking sender mocked, `routes.ts` "My trips", `booking-lists.ts`, the `/dashboard/bookings`, `/trips` and `/trips/[bookingId]` pages. Every existing billing test stays unchanged and passing.
- Agent: the job (validation non-retriable, charge read, retries on Stripe and database errors, outcome logging levels, concurrency key), the RPC wrapper, `retrieveLatestChargeId` with a mocked Stripe client, both email builders, both outbox kinds in `processOutboxRow`.

### Test Coverage

- `supabase/tests/booking_payment.test.sql` (pgTAP): catches a paid booking not confirming, a double confirmation or double email on redelivery, a confirmation on an amount/currency/booking mismatch, a status change on an expired or cancelled booking, a missing outbox kind or outcome value, wrong grants, and a cross-tenant leak through `outbox_booking_email`, `booking_guest_names` or `guest_trips`. None of this exists today.
- `supabase/tests/booking_payment_concurrent.test.sql` (pgTAP + dblink): catches two concurrent events both confirming or both queuing emails (a broken lock order or a missing `where status` guard).
- `apps/web/src/lib/stripe-webhook.unit.test.ts` and `route.unit.test.ts` (Vitest unit): catches a paid booking Checkout still answered `ignored`, the wrong event id or data, a lowercase currency, and a lost event on send failure (must be 500).
- `apps/guest-communication-agent/tests/bookings/stripe-booking-event.unit.test.ts` (Vitest unit): catches retrying invalid data forever, swallowing Stripe or database errors, and wrong log levels.
- `apps/guest-communication-agent/tests/bookings/stripe-booking-event.integration.test.ts` (Vitest integration, local stack): catches a mismatch between the job's named arguments and the SQL signature (PostgREST resolves by name), and the full confirm path end to end without Stripe.
- `apps/guest-communication-agent/tests/outbox/emails.unit.test.ts` and `process-outbox.unit.test.ts` (Vitest unit): catches unknown-kind failures for the new kinds, wrong recipients, wrong cents formatting, and a Stripe id in an email.
- `apps/web/src/app/dashboard/bookings/page.unit.test.ts`, `apps/web/src/app/trips/page.unit.test.ts`, `apps/web/src/lib/booking-lists.unit.test.ts`, `apps/web/src/lib/routes.unit.test.ts` (Vitest unit): catches the lists showing to the wrong audience, a hold not labelled "Waiting for payment", and "My trips" missing or shown while the flag is off.

### Edge Cases

- Same event id delivered twice, also concurrently (second waits on the `stripe_event` primary key, then `duplicate`).
- Two different event ids for the same session at the same time (`confirmed` + `already_confirmed`, one pair of outbox rows).
- Hold past `hold_expires_at` but still `hold`: confirms.
- Booking `expired` or `cancelled`: `payment_after_expiry`, status unchanged, payment paid, event logged once.
- Amount, currency or `booking_id` mismatch: `unknown_booking`, `payment_failed {reason: mismatch}`, never confirms.
- Session from another environment / test event: `unknown_booking`, only the `stripe_event` row.
- Stripe currency lowercase (`eur`) vs stored `EUR`: uppercased in the normalizer, validated uppercase in the agent.
- Payment intent without a charge yet: `charge_id` null is accepted.
- Unpaid payment-mode completion (should not happen with cards): ignored, logged.
- `checkout.session.expired` in payment mode: ignored in this slice.
- Booking deleted (tenant offboarded) before the email is sent: `booking_gone`; booking cancelled before sending: `booking_not_confirmed`; tenant with no members or guest without email: `no_recipients`.
- Guest without a name: host email and dashboard fall back to "Guest".
- Subscription Checkout and subscription events: unchanged behaviour and outcomes.

## Acceptance Criteria

- A paid payment-mode `checkout.session.completed` with a UUID `metadata.booking_id` is sent as `booking/stripe-event.received` with id `stripe-booking-<evt_id>`; a failed send answers 500.
- `apply_booking_payment_event` confirms a `hold` booking exactly once in one transaction with the payment (`paid`, pi, charge, `paid_at`), one `booking_event` `paid` and two outbox rows (`booking-confirmed-<id>`, `booking-host-new-<id>`), and records `stripe_event.outcome` and `processed_at`.
- Redelivery returns `duplicate` and writes nothing; a second event id returns `already_confirmed` and writes nothing new; a mismatch never confirms; expired and cancelled bookings return `payment_after_expiry` without a status change.
- Only the service role can execute `apply_booking_payment_event`, `private.confirm_booking_payment` and `outbox_booking_email`; `booking_guest_names` and `guest_trips` never return another tenant's or another guest's rows.
- The agent job validates its data (non-retriable on invalid data), reads the charge id in step `charge`, applies in step `apply`, runs one at a time per booking, and logs `unknown_booking` and `payment_after_expiry` as warnings with booking and event ids only.
- The outbox worker sends "Your stay at <unit> is confirmed" to the guest and "New booking: <unit>, <dates>" to every tenant member, with totals formatted from integer cents, no Stripe ids, and the skip reasons `booking_gone` / `booking_not_confirmed`.
- With `BOOKINGS_ENABLED=true`, `/dashboard/bookings` lists the tenant's bookings (holds as "Waiting for payment") with guest names for members only, `/trips` lists the guest's own bookings linking to `/trips/<id>`, the account menu shows "My trips" to guests, and `/trips/<id>` shows "Confirmed". With the flag off all three are 404 and the links are hidden.
- Host billing tests and behaviour are unchanged.
- No em-dash in any file; typecheck, lint, format, knip, unit and integration tests, pgTAP and build pass.

## Validation Commands

Execute every command to validate the feature works correctly with zero regressions.

- `yarn turbo run typecheck --filter=./apps/web --filter=./apps/guest-communication-agent` - types of both apps, including the unchanged billing tests against the new handler signature.
- `yarn turbo run lint --filter=./apps/web --filter=./apps/guest-communication-agent` - lint rules (`@/` imports, no service role in web `src/`).
- `yarn prettier --check .` - formatting of code, SQL-adjacent docs and the spec.
- `yarn knip` - no unused exports or files from the new modules.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - unit, dom and integration tests of both apps (integration tests run when the local stack is up).
- `yarn turbo run build --filter=./apps/web --filter=./apps/guest-communication-agent` - both apps build without env.
- `yarn supabase start` - local Docker database (idempotent).
- `yarn supabase db reset` - applies every migration, the new one included, from scratch.
- `yarn supabase test db` - every pgTAP file, including `booking_payment.test.sql` and `booking_payment_concurrent.test.sql`.
- `yarn turbo run test --filter=./apps/web --filter=./apps/guest-communication-agent` - again after the reset, so the integration tests run against the new schema.
- `yarn check:em-dash` - no em-dash character in any tracked file (spec included).

## Notes

- No new dependency: `stripe`, `inngest`, `zod` are already in both apps.
- `normalizeStripeEvent` is not modified; the payment branch is a sibling normalizer dispatched by `handleStripeWebhook`. This is the way to honour "subscription unit tests pass unchanged" (they type the billing return value directly and call the handler with `send` only), while the route still gains the payment branch the issue asks for.
- `outbox_booking_email` returns `booking_status` in addition to the issue's field list, only so the worker can skip with `booking_not_confirmed`; it is not an id or message text.
- `guest_trips()` is a small addition not named in the issue: guests cannot read `property_unit` through RLS, so `/trips` needs a definer reader for the unit name (same rules as `guest_booking`). It gets pgTAP isolation tests.
- `grant usage on schema private to service_role` is required because the service role has no usage on `private` today and `apply_booking_payment_event` is security invoker; execute stays per function.
- The host list is ordered by `start_date` descending with a limit of 100 and no "today" split, so no server or UTC "today" is used; an upcoming/past split by `private.unit_local_today` can come later.
- `payment_after_expiry` is logged once (only when the payment moved from open to paid in that call); M4.5 replaces that branch with re-confirm or refund.
- Manual acceptance (owner, test mode only): `BOOKINGS_ENABLED=true`, `stripe listen`, pay with 4242 4242 4242 4242, see Mailpit, the trip page, the dashboard list, the busy calendar and the iCal export; then `stripe events resend <evt_id>` gives `duplicate`. ADW never starts the dev servers.
- No paid eval runs: the agent's prompt and tools do not change.
- Commits: `db` scope for the migration and pgTAP, `web` and `guest-communication-agent` scopes for the apps, no scope for docs and the spec.
