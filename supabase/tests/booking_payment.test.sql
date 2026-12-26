-- The booking payment confirmation (issue #163, D2, D4, D5, D6): apply_booking_payment_event's
-- outcomes (confirmed, duplicate, already_confirmed, unknown_booking, mismatch, a hold past its
-- expiry, and since issue #164 reconfirmed and refund_required for a payment of an expired or
-- cancelled booking: the M4.4 payment_after_expiry dead end is gone), the outbox rows and their
-- dedupe keys,
-- private.confirm_booking_payment (the sweeper path), grants, outbox_booking_email,
-- booking_guest_names and guest_trips isolation.
begin;
select plan(75);
select tests.seed_two_tenants();

-- A day relative to today in Europe/Lisbon, the seeded properties' time zone.
create function tests.local_day(p_offset integer)
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'Europe/Lisbon')::date + p_offset;
$$;

-- The service role's call of apply_booking_payment_event with the defaults of this file.
create function tests.apply_paid(
  p_event_id text,
  p_session text,
  p_booking uuid,
  p_amount bigint default 20000,
  p_currency text default 'EUR'
)
returns text
language sql
volatile
set search_path = ''
as $$
  select public.apply_booking_payment_event(
    p_event_id, 'checkout.session.completed', now(), p_session, p_booking,
    'pi_' || p_event_id, 'ch_' || p_event_id, p_amount, p_currency
  );
$$;
-- The tests schema grants usage to anon and authenticated only; this transaction is rolled back.
grant usage on schema tests to service_role;
grant execute on function tests.apply_paid(text, text, uuid, bigint, text) to service_role;

-- Fixture -------------------------------------------------------------------------------------
-- Tenant A: unit A has address and times; guest X holds b1 (confirmed path), b2 (mismatches),
-- b3 (hold past its expiry), b4 (expired), b5 (cancelled), b6 (sweeper path). Tenant B: guest Y
-- holds bB on unit B. Every payment is open, 20000 EUR.
-- Tenant A can take bookings (a late payment is reconfirmed only then, issue #205).
update public.tenant
  set stripe_account_id = 'acct_test_a',
    stripe_account_transfers_active = true,
    stripe_account_payouts_enabled = true
  where id = '00000000-0000-0000-0000-00000000000a';
update public.property set address = 'Rua A 1, Lisbon'
  where id = '00000000-0000-0000-0001-00000000000a';
update public.property_unit set check_in_time = '15:00', check_out_time = '11:00'
  where id = '00000000-0000-0000-0002-00000000000a';

insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  hold_expires_at, nightly, total_cents, currency, client_request_id
) values
  ('00000000-0000-0000-000b-0000000000b1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(10), tests.local_day(12), 2, 'hold', now() + interval '30 minutes',
    '[{}, {}]', 20000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-0000000000b2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(14), tests.local_day(16), 2, 'hold', now() + interval '30 minutes',
    '[{}, {}]', 20000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-0000000000b3', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(18), tests.local_day(20), 2, 'hold', now() - interval '1 minute',
    '[{}, {}]', 20000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-0000000000b4', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(22), tests.local_day(24), 2, 'expired', null,
    '[{}, {}]', 20000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-0000000000b5', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(30), tests.local_day(32), 2, 'cancelled', null,
    '[{}, {}]', 20000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-0000000000b6', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(26), tests.local_day(28), 2, 'hold', now() + interval '30 minutes',
    '[{}, {}]', 20000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-0000000000bb', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0002-00000000000b', '00000000-0000-0000-0003-0000000000d2',
    tests.local_day(10), tests.local_day(12), 2, 'hold', now() + interval '30 minutes',
    '[{}, {}]', 20000, 'EUR', gen_random_uuid());

insert into public.payment (
  tenant_id, booking_id, stripe_checkout_session_id, amount_cents, currency
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-0000000000b1',
    'cs_test_b1', 20000, 'EUR'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-0000000000b2',
    'cs_test_b2', 20000, 'EUR'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-0000000000b3',
    'cs_test_b3', 20000, 'EUR'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-0000000000b4',
    'cs_test_b4', 20000, 'EUR'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-0000000000b5',
    'cs_test_b5', 20000, 'EUR'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-0000000000b6',
    'cs_test_b6', 20000, 'EUR'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-000b-0000000000bb',
    'cs_test_bb', 20000, 'EUR');

-- hold to confirmed ---------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_b1_a', 'cs_test_b1', '00000000-0000-0000-000b-0000000000b1'),
  'confirmed',
  'a paid session of a hold confirms it'
);
reset role;

select is(
  (select status from public.booking where id = '00000000-0000-0000-000b-0000000000b1'),
  'confirmed', 'the booking is confirmed'
);
select isnt(
  (select confirmed_at from public.booking where id = '00000000-0000-0000-000b-0000000000b1'),
  null, 'confirmed_at is set'
);
select is(
  (select hold_expires_at from public.booking where id = '00000000-0000-0000-000b-0000000000b1'),
  null, 'hold_expires_at is cleared'
);
select is(
  (select status from public.payment where stripe_checkout_session_id = 'cs_test_b1'),
  'paid', 'the payment is paid'
);
select is(
  (select stripe_payment_intent_id from public.payment
    where stripe_checkout_session_id = 'cs_test_b1'),
  'pi_evt_b1_a', 'the payment intent id is stored'
);
select is(
  (select stripe_charge_id from public.payment where stripe_checkout_session_id = 'cs_test_b1'),
  'ch_evt_b1_a', 'the charge id is stored'
);
select isnt(
  (select paid_at from public.payment where stripe_checkout_session_id = 'cs_test_b1'),
  null, 'paid_at is set'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000000b1' and type = 'paid'),
  1, 'exactly one paid event'
);
select is(
  (select data from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000000b1' and type = 'paid'),
  '{"payment_intent_id": "pi_evt_b1_a", "amount_cents": 20000, "currency": "EUR"}'::jsonb,
  'the paid event holds ids and amounts only'
);
select results_eq(
  $$select kind, dedupe_key, payload, tenant_id from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000b-0000000000b1' order by kind$$,
  $$values
    ('guest_booking_confirmed'::text, 'booking-confirmed-00000000-0000-0000-000b-0000000000b1'::text,
      '{"booking_id": "00000000-0000-0000-000b-0000000000b1"}'::jsonb,
      '00000000-0000-0000-0000-00000000000a'::uuid),
    ('host_new_booking', 'booking-host-new-00000000-0000-0000-000b-0000000000b1',
      '{"booking_id": "00000000-0000-0000-000b-0000000000b1"}'::jsonb,
      '00000000-0000-0000-0000-00000000000a'::uuid)$$,
  'exactly the two confirmation outbox rows, in the booking''s tenant'
);
select results_eq(
  $$select type, stripe_object_id, outcome, processed_at is not null
    from public.stripe_event where event_id = 'evt_b1_a'$$,
  $$values ('checkout.session.completed'::text, 'cs_test_b1'::text, 'confirmed'::text, true)$$,
  'the stripe_event row records the outcome and processed_at'
);

-- duplicate and already_confirmed ---------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_b1_a', 'cs_test_b1', '00000000-0000-0000-000b-0000000000b1'),
  'duplicate',
  'the same event id again is a duplicate'
);
reset role;
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000000b1' and type = 'paid'),
  1, 'duplicate: still one paid event'
);
select is(
  (select count(*)::integer from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000b-0000000000b1'),
  2, 'duplicate: still two outbox rows'
);
select is(
  (select count(*)::integer from public.stripe_event where event_id = 'evt_b1_a'),
  1, 'duplicate: one stripe_event row'
);

select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_b1_b', 'cs_test_b1', '00000000-0000-0000-000b-0000000000b1'),
  'already_confirmed',
  'a second event id for the same session is already_confirmed'
);
reset role;
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000000b1'),
  1, 'already_confirmed: no new booking event'
);
select is(
  (select count(*)::integer from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000b-0000000000b1'),
  2, 'already_confirmed: no new outbox row'
);
select is(
  (select outcome from public.stripe_event where event_id = 'evt_b1_b'),
  'already_confirmed', 'already_confirmed is stored'
);
select is(
  (select stripe_payment_intent_id from public.payment
    where stripe_checkout_session_id = 'cs_test_b1'),
  'pi_evt_b1_a', 'already_confirmed: the payment keeps the first intent'
);

-- unknown session ---------------------------------------------------------------------------------
create temp table counts_before on commit drop as
  select (select count(*) from public.booking_event) as events,
    (select count(*) from public.outbox) as outbox,
    (select count(*) from public.payment where status = 'paid') as paid;

select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_unknown', 'cs_test_nobody', '00000000-0000-0000-000b-0000000000b1'),
  'unknown_booking',
  'a session no payment has is unknown_booking'
);
reset role;
select ok(
  (select events = (select count(*) from public.booking_event)
      and outbox = (select count(*) from public.outbox)
      and paid = (select count(*) from public.payment where status = 'paid')
    from counts_before),
  'unknown session: nothing but the stripe_event row is written'
);
select is(
  (select outcome from public.stripe_event where event_id = 'evt_unknown'),
  'unknown_booking', 'unknown session: the outcome is stored'
);

-- mismatches ------------------------------------------------------------------------------------
-- Since issue #164 the first mismatch on the open payment refunds it (refund_required) and expires
-- the hold; the next ones find it refund_pending.
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_b2_booking', 'cs_test_b2', '00000000-0000-0000-000b-0000000000b1'),
  'refund_required',
  'another booking_id refunds the open payment (refund_required)'
);
select is(
  tests.apply_paid('evt_b2_amount', 'cs_test_b2', '00000000-0000-0000-000b-0000000000b2', 19999),
  'refund_required',
  'another amount on a refund_pending payment is refund_required'
);
select is(
  tests.apply_paid('evt_b2_currency', 'cs_test_b2', '00000000-0000-0000-000b-0000000000b2', 20000,
    'USD'),
  'refund_required',
  'another currency on a refund_pending payment is refund_required'
);
reset role;
select is(
  (select status from public.booking where id = '00000000-0000-0000-000b-0000000000b2'),
  'expired', 'mismatch: the hold is expired, never confirmed'
);
select is(
  (select status from public.payment where stripe_checkout_session_id = 'cs_test_b2'),
  'refund_pending', 'mismatch: the payment is refund_pending'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000000b2' and type = 'payment_failed'
      and data->>'reason' = 'mismatch' and data->>'checkout_session_id' = 'cs_test_b2'),
  3, 'mismatch: one payment_failed {reason: mismatch} event per variant'
);
select is(
  (select count(*)::integer from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000b-0000000000b2'
      and kind <> 'host_booking_conflict'),
  0, 'mismatch: no guest outbox row (host alerts: booking_conflict.test.sql)'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000000b1'),
  1, 'mismatch: nothing is logged on the booking named by the event'
);

-- a hold past hold_expires_at ---------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_b3', 'cs_test_b3', '00000000-0000-0000-000b-0000000000b3'),
  'confirmed',
  'a hold past hold_expires_at (still a hold) confirms'
);
reset role;
select is(
  (select status from public.booking where id = '00000000-0000-0000-000b-0000000000b3'),
  'confirmed', 'the late hold is confirmed'
);

-- expired and cancelled ---------------------------------------------------------------------------
-- Since issue #164: b4 (expired, nights free) is reconfirmed, b5 (cancelled) is refund_required.
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_b4_a', 'cs_test_b4', '00000000-0000-0000-000b-0000000000b4'),
  'reconfirmed',
  'a paid session of an expired booking with free nights is reconfirmed'
);
select is(
  tests.apply_paid('evt_b5_a', 'cs_test_b5', '00000000-0000-0000-000b-0000000000b5'),
  'refund_required',
  'a paid session of a cancelled booking is refund_required'
);
select is(
  tests.apply_paid('evt_b4_b', 'cs_test_b4', '00000000-0000-0000-000b-0000000000b4'),
  'already_confirmed',
  'a second event of the reconfirmed booking is already_confirmed'
);
reset role;
select results_eq(
  $$select id, status from public.booking
    where id in ('00000000-0000-0000-000b-0000000000b4', '00000000-0000-0000-000b-0000000000b5')
    order by id$$,
  $$values ('00000000-0000-0000-000b-0000000000b4'::uuid, 'confirmed'::text),
    ('00000000-0000-0000-000b-0000000000b5'::uuid, 'cancelled'::text)$$,
  'the expired booking is confirmed, the cancelled one stays cancelled'
);
select results_eq(
  $$select stripe_checkout_session_id, status, stripe_payment_intent_id from public.payment
    where stripe_checkout_session_id in ('cs_test_b4', 'cs_test_b5')
    order by stripe_checkout_session_id$$,
  $$values ('cs_test_b4'::text, 'paid'::text, 'pi_evt_b4_a'::text),
    ('cs_test_b5', 'refund_pending', 'pi_evt_b5_a')$$,
  'the payments keep the first intent: paid and refund_pending'
);
select is(
  (select count(*)::integer from public.booking_event where type = 'payment_after_expiry'),
  0, 'no payment_after_expiry event is written any more'
);
select results_eq(
  $$select kind from public.outbox
    where payload->>'booking_id' in ('00000000-0000-0000-000b-0000000000b4',
      '00000000-0000-0000-000b-0000000000b5')
      and kind <> 'host_booking_conflict'
    order by kind$$,
  $$values ('guest_booking_confirmed'::text), ('host_new_booking')$$,
  'the reconfirmed booking gets the two confirmation outbox rows, the refund none yet'
);
select is(
  (select outcome from public.stripe_event where event_id = 'evt_b4_b'),
  'already_confirmed', 'already_confirmed is stored'
);

-- outbox dedupe_key UNIQUE ------------------------------------------------------------------------
select throws_ok(
  $$insert into public.outbox (tenant_id, kind, payload, dedupe_key) values
    ('00000000-0000-0000-0000-00000000000a', 'guest_booking_confirmed',
      '{"booking_id": "00000000-0000-0000-000b-0000000000b1"}',
      'booking-confirmed-00000000-0000-0000-000b-0000000000b1')$$,
  '23505', null, 'a second booking-confirmed row of a booking is refused'
);

-- the sweeper path ------------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  private.confirm_booking_payment('00000000-0000-0000-000b-0000000000b6', 'pi_sweep_b6',
    'ch_sweep_b6'),
  'confirmed',
  'the service role confirms a hold through private.confirm_booking_payment'
);
reset role;
select is(
  (select count(*)::integer from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000b-0000000000b6'),
  2, 'the sweeper path queues the two emails'
);

-- 22004 on a missing argument -------------------------------------------------------------------
select set_config('role', 'service_role', true);
select throws_ok(
  $$select public.apply_booking_payment_event('evt_null', 'checkout.session.completed', now(),
    'cs_test_b2', '00000000-0000-0000-000b-0000000000b2', null, null, 20000, 'EUR')$$,
  '22004', null, 'a missing payment intent raises 22004'
);
reset role;
select is(
  (select count(*)::integer from public.stripe_event where event_id = 'evt_null'),
  0, 'a refused call writes no stripe_event row'
);

-- grants ----------------------------------------------------------------------------------------
select ok(
  not has_function_privilege('anon',
    'public.apply_booking_payment_event(text, text, timestamptz, text, uuid, text, text, bigint, text)',
    'execute')
  and not has_function_privilege('authenticated',
    'public.apply_booking_payment_event(text, text, timestamptz, text, uuid, text, text, bigint, text)',
    'execute'),
  'anon and authenticated cannot execute apply_booking_payment_event'
);
select ok(
  has_function_privilege('service_role',
    'public.apply_booking_payment_event(text, text, timestamptz, text, uuid, text, text, bigint, text)',
    'execute'),
  'service_role can execute apply_booking_payment_event'
);
select ok(
  not has_function_privilege('anon', 'private.confirm_booking_payment(uuid, text, text)', 'execute')
  and not has_function_privilege('authenticated',
    'private.confirm_booking_payment(uuid, text, text)', 'execute'),
  'anon and authenticated cannot execute private.confirm_booking_payment'
);
select ok(
  not has_function_privilege('anon', 'public.outbox_booking_email(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.outbox_booking_email(uuid)', 'execute'),
  'anon and authenticated cannot execute outbox_booking_email'
);
select ok(
  not has_function_privilege('anon', 'public.booking_guest_names(uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.guest_trips()', 'execute'),
  'anon cannot execute booking_guest_names or guest_trips'
);
select is(
  (select array_agg(p.proname::text order by p.proname) from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and has_function_privilege('service_role', p.oid, 'execute')),
  array['apply_booking_payment', 'blocked_date_is_echo', 'confirm_booking_payment',
    'expire_stale_unit_holds', 'is_own_unit_export_uid', 'kb_review_due',
    'kb_review_emails_to_queue', 'open_booking_conflicts', 'queue_kb_review_emails',
    'queue_waiting_question_reminders', 'settle_late_payment', 'tenant_can_take_bookings',
    'unit_local_today', 'waiting_question_reminders_to_queue']::text[],
  '[schema] the service role may execute only these fourteen private functions (unit_local_today since #165, expire_stale_unit_holds since #205, the conflict helpers since #210, queue_waiting_question_reminders since #264, kb_review_due and queue_kb_review_emails since #279, the two _to_queue functions since #338)'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.apply_booking_payment_event('evt_owner', 'checkout.session.completed', now(),
    'cs_test_b2', '00000000-0000-0000-000b-0000000000b2', 'pi_owner', null, 20000, 'EUR')$$,
  '42501', null, 'an authenticated owner cannot call apply_booking_payment_event'
);
select tests.clear_authentication();

-- outbox_booking_email ----------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select results_eq(
  $$select booking_status, guest_email, guest_name, host_recipients, tenant_name, unit_name,
      property_address, check_in_time, check_out_time, guests_count, total_cents, currency,
      booking_path
    from public.outbox_booking_email('00000000-0000-0000-000b-0000000000b1')$$,
  $$values ('confirmed'::text, 'guest-x@test.local'::text, 'Guest X'::text,
    array['owner-a@test.local', 'staff-a@test.local']::text[], 'Tenant A'::text, 'Unit A'::text,
    'Rua A 1, Lisbon'::text, '15:00'::time, '11:00'::time, 2, 20000::bigint, 'EUR'::text,
    '/trips/00000000-0000-0000-000b-0000000000b1'::text)$$,
  'outbox_booking_email returns the guest, every member of the booking''s tenant and the stay'
);
select results_eq(
  $$select start_date, end_date
    from public.outbox_booking_email('00000000-0000-0000-000b-0000000000b1')$$,
  $$values (tests.local_day(10), tests.local_day(12))$$,
  'outbox_booking_email returns the dates'
);
select ok(
  not exists (
    select 1 from public.outbox_booking_email('00000000-0000-0000-000b-0000000000b1') e
    where 'owner-b@test.local' = any(e.host_recipients)
  ),
  'outbox_booking_email never names tenant B''s members'
);
select is_empty(
  $$select * from public.outbox_booking_email('00000000-0000-0000-000b-0000000000ff')$$,
  'outbox_booking_email returns no row for an unknown booking'
);
select is(
  (select booking_status from public.outbox_booking_email('00000000-0000-0000-000b-0000000000b5')),
  'cancelled', 'outbox_booking_email returns the status of a booking that is not confirmed'
);
reset role;

-- booking_guest_names -----------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select booking_id, guest_name from public.booking_guest_names(array[
      '00000000-0000-0000-000b-0000000000b1', '00000000-0000-0000-000b-0000000000b2',
      '00000000-0000-0000-000b-0000000000bb']::uuid[])
    order by booking_id$$,
  $$values ('00000000-0000-0000-000b-0000000000b1'::uuid, 'Guest X'::text),
    ('00000000-0000-0000-000b-0000000000b2'::uuid, 'Guest X'::text)$$,
  'owner A gets the guest names of A''s bookings and nothing for a B booking'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  (select count(*)::integer from public.booking_guest_names(array[
    '00000000-0000-0000-000b-0000000000b1']::uuid[])),
  1, 'staff A gets the names too'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$select * from public.booking_guest_names(array[
    '00000000-0000-0000-000b-0000000000b1', '00000000-0000-0000-000b-0000000000b2']::uuid[])$$,
  'owner B gets nothing for A''s bookings'
);
select results_eq(
  $$select booking_id, guest_name from public.booking_guest_names(array[
    '00000000-0000-0000-000b-0000000000bb']::uuid[])$$,
  $$values ('00000000-0000-0000-000b-0000000000bb'::uuid, 'Guest Y'::text)$$,
  'owner B gets the name of B''s booking'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty(
  $$select * from public.booking_guest_names(array[
    '00000000-0000-0000-000b-0000000000b1']::uuid[])$$,
  'the guest gets nothing from booking_guest_names'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty(
  $$select * from public.booking_guest_names(array[
    '00000000-0000-0000-000b-0000000000b1', '00000000-0000-0000-000b-0000000000bb']::uuid[])$$,
  'a stranger gets nothing from booking_guest_names'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.booking_guest_names(array['00000000-0000-0000-000b-0000000000b1']::uuid[])$$,
  '42501', null, 'anon cannot call booking_guest_names'
);
select tests.clear_authentication();

-- guest_trips -------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  $$select booking_id, unit_name, status, nights, total_cents, currency, payment_status
    from public.guest_trips()$$,
  $$values
    ('00000000-0000-0000-000b-0000000000b5'::uuid, 'Unit A'::text, 'cancelled'::text, 2,
      20000::bigint, 'EUR'::text, 'refund_pending'::text),
    ('00000000-0000-0000-000b-0000000000b6'::uuid, 'Unit A', 'confirmed', 2, 20000::bigint, 'EUR',
      'paid'),
    ('00000000-0000-0000-000b-0000000000b4'::uuid, 'Unit A', 'confirmed', 2, 20000::bigint, 'EUR',
      'paid'),
    ('00000000-0000-0000-000b-0000000000b3'::uuid, 'Unit A', 'confirmed', 2, 20000::bigint, 'EUR',
      'paid'),
    ('00000000-0000-0000-000b-0000000000b2'::uuid, 'Unit A', 'expired', 2, 20000::bigint, 'EUR',
      'refund_pending'),
    ('00000000-0000-0000-000b-0000000000b1'::uuid, 'Unit A', 'confirmed', 2, 20000::bigint, 'EUR',
      'paid')$$,
  'guest X sees exactly their own bookings with unit names, newest stay first'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select results_eq(
  $$select booking_id, unit_name from public.guest_trips()$$,
  $$values ('00000000-0000-0000-000b-0000000000bb'::uuid, 'Unit B'::text)$$,
  'guest Y sees only their own booking'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is_empty(
  $$select * from public.guest_trips()$$,
  'owner A (no guest row) gets no trips'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty(
  $$select * from public.guest_trips()$$,
  'a stranger gets no trips'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.guest_trips()$$,
  '42501', null, 'anon cannot call guest_trips'
);
select tests.clear_authentication();

-- constraints -------------------------------------------------------------------------------------
select throws_ok(
  $$update public.stripe_event set outcome = 'nonsense' where event_id = 'evt_b1_a'$$,
  '23514', null, 'stripe_event_outcome_check still refuses an unknown outcome'
);
select lives_ok(
  $$update public.stripe_event set outcome = 'applied' where event_id = 'evt_b1_a'$$,
  'stripe_event_outcome_check keeps the billing outcomes'
);
select throws_ok(
  $$insert into public.outbox (tenant_id, kind, payload, dedupe_key) values
    ('00000000-0000-0000-0000-00000000000a', 'nonsense', '{}', 'nonsense-1')$$,
  '23514', null, 'outbox_kind_check still refuses an unknown kind'
);
select lives_ok(
  $$insert into public.outbox (tenant_id, kind, payload, dedupe_key) values
    ('00000000-0000-0000-0000-00000000000a', 'host_ical_feed_failing', '{}', 'kind-kept-1')$$,
  'outbox_kind_check keeps the existing kinds'
);

select * from finish();
rollback;
