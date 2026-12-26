-- The hold expiry sweeper and the two lanes (issue #164, D2, D4, D5, D6): claim_expired_holds,
-- claim_unsettled_bookings, release_booking_hold_system, the late payment rule of
-- private.confirm_booking_payment (reconfirmed or refund_required, also for rows M4.4 left as
-- payment_after_expiry), the late hold over a blocked_date, the mismatch refund,
-- confirm_booking_from_sweeper, pending_booking_refund, record_booking_refund,
-- record_booking_refund_failure, outbox_booking_refund_email, grants and constraints.
begin;
select plan(112);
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

-- A booking of unit A: guest X unless p_guest is given, two nights from day p_from.
create function tests.add_booking(
  p_id uuid,
  p_status text,
  p_from integer,
  p_hold_expires_at timestamptz default null,
  p_guest uuid default '00000000-0000-0000-0003-0000000000d1'
)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.booking (
    id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    hold_expires_at, nightly, total_cents, currency, client_request_id
  ) values (
    p_id, '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a', p_guest,
    tests.local_day(p_from), tests.local_day(p_from + 2), 2, p_status, p_hold_expires_at,
    '[{}, {}]', 20000, 'EUR', gen_random_uuid()
  );
$$;

-- The booking's payment, 20000 EUR.
create function tests.add_payment(
  p_booking uuid,
  p_session text,
  p_status text default 'open',
  p_intent text default null
)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.payment (
    tenant_id, booking_id, stripe_checkout_session_id, stripe_payment_intent_id, amount_cents,
    currency, status, paid_at
  ) values (
    '00000000-0000-0000-0000-00000000000a', p_booking, p_session, p_intent, 20000, 'EUR',
    p_status, case when p_status = 'paid' then now() end
  );
$$;

-- A blocked date of unit A (feed A) over [day p_from, day p_to).
create function tests.add_blocked(p_uid text, p_from integer, p_to integer)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.blocked_date (tenant_id, property_unit_id, ical_feed_id, ical_uid,
    start_date, end_date)
  values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-00000000000a', p_uid, tests.local_day(p_from), tests.local_day(p_to));
$$;

-- The tests schema grants usage to anon and authenticated only; this transaction is rolled back.
grant usage on schema tests to service_role;
grant execute on function tests.apply_paid(text, text, uuid, bigint, text) to service_role;
grant execute on function tests.local_day(integer) to service_role;

-- Fixture -------------------------------------------------------------------------------------
-- Tenant A can take bookings (a late payment is reconfirmed only then, issue #205).
update public.tenant
  set stripe_account_id = 'acct_test_a',
    stripe_account_transfers_active = true,
    stripe_account_payouts_enabled = true
  where id = '00000000-0000-0000-0000-00000000000a';

-- Unit A, guest X unless noted. Every payment is 20000 EUR.
--   e1 hold due 10 min ago, open cs_e1        e2 hold due 5 min ago, no payment
--   e3 live hold, open cs_e3                  e4 confirmed, paid cs_e4
--   e5 hold due 20 min ago, open cs_e5        u1 expired, open cs_u1
--   f1 expired, open cs_f1 (nights free)      f2 expired, open cs_f2; f2b guest Y's live hold
--   f3 expired, open cs_f3, blocked overlap   f4 expired, open cs_f4, blocked date on check-out day
--   f5 cancelled, open cs_f5                  g1 expired, paid cs_g1 (legacy, nights free)
--   g2 expired, paid cs_g2 (legacy); g2b guest Y's confirmed booking over its nights
--   h1 hold due 4 min ago, open cs_h1, blocked overlap    h2 hold due 3 min ago, open cs_h2
--   m1 live hold, open cs_m1 (mismatch)       s1 hold due 2 min ago, open cs_s1 (sweeper)
--   x1 expired, expired cs_x1   x2 expired, refund_pending cs_x2   x3 expired, refunded cs_x3
select tests.add_booking('00000000-0000-0000-000e-0000000000e1', 'hold', 2, now() - interval '10 minutes');
select tests.add_booking('00000000-0000-0000-000e-0000000000e2', 'hold', 4, now() - interval '5 minutes');
select tests.add_booking('00000000-0000-0000-000e-0000000000e3', 'hold', 6, now() + interval '30 minutes');
select tests.add_booking('00000000-0000-0000-000e-0000000000e4', 'confirmed', 8);
select tests.add_booking('00000000-0000-0000-000e-0000000000e5', 'hold', 10, now() - interval '20 minutes');
select tests.add_booking('00000000-0000-0000-000e-0000000000a1', 'expired', 12);
select tests.add_booking('00000000-0000-0000-000e-0000000000f1', 'expired', 14);
select tests.add_booking('00000000-0000-0000-000e-0000000000f2', 'expired', 16);
select tests.add_booking('00000000-0000-0000-000e-0000000002f2', 'hold', 17, now() + interval '30 minutes',
  '00000000-0000-0000-0003-0000000000d2');
select tests.add_booking('00000000-0000-0000-000e-0000000000f3', 'expired', 20);
select tests.add_booking('00000000-0000-0000-000e-0000000000f4', 'expired', 24);
select tests.add_booking('00000000-0000-0000-000e-0000000000f5', 'cancelled', 28);
select tests.add_booking('00000000-0000-0000-000e-000000000001', 'expired', 32);
select tests.add_booking('00000000-0000-0000-000e-000000000002', 'expired', 36);
select tests.add_booking('00000000-0000-0000-000e-000000000b02', 'confirmed', 37, null,
  '00000000-0000-0000-0003-0000000000d2');
select tests.add_booking('00000000-0000-0000-000e-0000000000b1', 'hold', 40, now() - interval '4 minutes');
select tests.add_booking('00000000-0000-0000-000e-0000000000b2', 'hold', 44, now() - interval '3 minutes');
select tests.add_booking('00000000-0000-0000-000e-0000000000c1', 'hold', 48, now() + interval '30 minutes');
select tests.add_booking('00000000-0000-0000-000e-0000000000d1', 'hold', 52, now() - interval '2 minutes');
select tests.add_booking('00000000-0000-0000-000e-0000000000a7', 'expired', 56);
select tests.add_booking('00000000-0000-0000-000e-0000000000a8', 'expired', 60);
select tests.add_booking('00000000-0000-0000-000e-0000000000a9', 'expired', 64);

select tests.add_payment('00000000-0000-0000-000e-0000000000e1', 'cs_e1');
select tests.add_payment('00000000-0000-0000-000e-0000000000e3', 'cs_e3');
select tests.add_payment('00000000-0000-0000-000e-0000000000e4', 'cs_e4', 'paid', 'pi_e4');
select tests.add_payment('00000000-0000-0000-000e-0000000000e5', 'cs_e5');
select tests.add_payment('00000000-0000-0000-000e-0000000000a1', 'cs_u1');
select tests.add_payment('00000000-0000-0000-000e-0000000000f1', 'cs_f1');
select tests.add_payment('00000000-0000-0000-000e-0000000000f2', 'cs_f2');
select tests.add_payment('00000000-0000-0000-000e-0000000002f2', 'cs_f2b');
select tests.add_payment('00000000-0000-0000-000e-0000000000f3', 'cs_f3');
select tests.add_payment('00000000-0000-0000-000e-0000000000f4', 'cs_f4');
select tests.add_payment('00000000-0000-0000-000e-0000000000f5', 'cs_f5');
select tests.add_payment('00000000-0000-0000-000e-000000000001', 'cs_g1', 'paid', 'pi_g1');
select tests.add_payment('00000000-0000-0000-000e-000000000002', 'cs_g2', 'paid', 'pi_g2');
select tests.add_payment('00000000-0000-0000-000e-0000000000b1', 'cs_h1');
select tests.add_payment('00000000-0000-0000-000e-0000000000b2', 'cs_h2');
select tests.add_payment('00000000-0000-0000-000e-0000000000c1', 'cs_m1');
select tests.add_payment('00000000-0000-0000-000e-0000000000d1', 'cs_s1');
select tests.add_payment('00000000-0000-0000-000e-0000000000a7', 'cs_x1', 'expired');
select tests.add_payment('00000000-0000-0000-000e-0000000000a8', 'cs_x2', 'refund_pending', 'pi_x2');
select tests.add_payment('00000000-0000-0000-000e-0000000000a9', 'cs_x3', 'refunded', 'pi_x3');

-- f3: a blocked night inside the stay. f4: a blocked date starting on its check-out day.
-- h1: a blocked night inside the late hold.
select tests.add_blocked('uid-f3', 21, 22);
select tests.add_blocked('uid-f4', 26, 27);
select tests.add_blocked('uid-h1', 41, 42);

create temp table fixture_ids on commit drop as
  select id from public.booking where id::text like '00000000-0000-0000-000e-%';
grant select on fixture_ids to service_role;

-- claim_unsettled_bookings ------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select results_eq(
  $$select booking_id, checkout_session_id, payment_status
    from public.claim_unsettled_bookings(200)
    where booking_id in (select id from fixture_ids)
    order by checkout_session_id$$,
  $$values
    ('00000000-0000-0000-000e-0000000000f1'::uuid, 'cs_f1'::text, 'open'::text),
    ('00000000-0000-0000-000e-0000000000f2'::uuid, 'cs_f2', 'open'),
    ('00000000-0000-0000-000e-0000000000f3'::uuid, 'cs_f3', 'open'),
    ('00000000-0000-0000-000e-0000000000f4'::uuid, 'cs_f4', 'open'),
    ('00000000-0000-0000-000e-0000000000f5'::uuid, 'cs_f5', 'open'),
    ('00000000-0000-0000-000e-000000000001'::uuid, 'cs_g1', 'paid'),
    ('00000000-0000-0000-000e-000000000002'::uuid, 'cs_g2', 'paid'),
    ('00000000-0000-0000-000e-0000000000a1'::uuid, 'cs_u1', 'open')$$,
  'claim_unsettled_bookings returns expired and cancelled bookings with an open or paid payment only'
);
select is(
  (select count(*)::integer from public.claim_unsettled_bookings(1)),
  1, 'claim_unsettled_bookings honours batch_size'
);
reset role;

-- claim_expired_holds -----------------------------------------------------------------------------
create temp table counts_before on commit drop as
  select (select count(*) from public.booking_event) as events,
    (select count(*) from public.booking where status = 'hold') as holds;

select set_config('role', 'service_role', true);
select results_eq(
  $$select booking_id, checkout_session_id from public.claim_expired_holds(200)
    where booking_id in (select id from fixture_ids)$$,
  $$values
    ('00000000-0000-0000-000e-0000000000e5'::uuid, 'cs_e5'::text),
    ('00000000-0000-0000-000e-0000000000e1'::uuid, 'cs_e1'),
    ('00000000-0000-0000-000e-0000000000e2'::uuid, null),
    ('00000000-0000-0000-000e-0000000000b1'::uuid, 'cs_h1'),
    ('00000000-0000-0000-000e-0000000000b2'::uuid, 'cs_h2'),
    ('00000000-0000-0000-000e-0000000000d1'::uuid, 'cs_s1')$$,
  'claim_expired_holds returns only due holds, oldest first, a null session without a payment'
);
select results_eq(
  $$select booking_id from public.claim_expired_holds(1)$$,
  $$values ('00000000-0000-0000-000e-0000000000e5'::uuid)$$,
  'claim_expired_holds(1) returns the oldest due hold only'
);
select is(
  (select count(*)::integer from public.claim_expired_holds(0)),
  1, 'batch_size 0 is clamped to 1'
);
select is(
  (select count(*)::integer from public.claim_expired_holds(-5)),
  1, 'a negative batch_size is clamped to 1'
);
select is(
  (select count(*)::integer from public.claim_expired_holds(null)),
  6, 'a null batch_size uses the default'
);
select is(
  (select count(*)::integer from public.claim_expired_holds(500)),
  6, 'a batch_size above 200 is accepted (clamped)'
);
reset role;
select ok(
  (select events = (select count(*) from public.booking_event)
      and holds = (select count(*) from public.booking where status = 'hold')
    from counts_before),
  'the claims change no row'
);

-- release_booking_hold_system ---------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e1', 'sweeper'),
  'released', 'the sweeper releases a due hold'
);
select is(
  public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e1', 'sweeper'),
  'already_done', 'a second release is already_done'
);
select is(
  public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e2',
    'checkout_never_created'),
  'released', 'a hold without Checkout is released'
);
select is(
  public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e5', 'session_expired',
    'evt_bkexp_e5', 'cs_e5'),
  'released', 'the webhook releases the hold of an expired session'
);
select is(
  public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e5', 'session_expired',
    'evt_bkexp_e5', 'cs_e5'),
  'duplicate', 'a redelivered expired event is a duplicate'
);
select is(
  public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e3', 'session_expired',
    'evt_bkexp_wrong', 'cs_wrong'),
  'unknown_booking', 'a session the booking''s payment does not have is unknown_booking'
);
select is(
  public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e3',
    'checkout_never_created'),
  'already_done', 'checkout_never_created does not release a hold that has a payment'
);
select is(
  public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e4', 'sweeper'),
  'already_done', 'a confirmed booking is already_done'
);
select is(
  public.release_booking_hold_system('00000000-0000-0000-000e-0000000000a1', 'sweeper'),
  'already_done', 'an expired booking is already_done'
);
select is(
  public.release_booking_hold_system('00000000-0000-0000-000e-0000000000ff', 'sweeper'),
  'unknown_booking', 'an unknown booking is unknown_booking'
);
select throws_ok(
  $$select public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e3', 'whim')$$,
  '22023', null, 'an unknown reason raises 22023'
);
select throws_ok(
  $$select public.release_booking_hold_system(null, 'sweeper')$$,
  '22004', null, 'a null booking_id raises 22004'
);
reset role;

select results_eq(
  $$select id, status from public.booking
    where id in ('00000000-0000-0000-000e-0000000000e1', '00000000-0000-0000-000e-0000000000e2',
      '00000000-0000-0000-000e-0000000000e3', '00000000-0000-0000-000e-0000000000e4',
      '00000000-0000-0000-000e-0000000000e5')
    order by id$$,
  $$values ('00000000-0000-0000-000e-0000000000e1'::uuid, 'expired'::text),
    ('00000000-0000-0000-000e-0000000000e2'::uuid, 'expired'),
    ('00000000-0000-0000-000e-0000000000e3'::uuid, 'hold'),
    ('00000000-0000-0000-000e-0000000000e4'::uuid, 'confirmed'),
    ('00000000-0000-0000-000e-0000000000e5'::uuid, 'expired')$$,
  'released holds are expired; the live hold and the confirmed booking are untouched'
);
select results_eq(
  $$select booking_id, data from public.booking_event
    where type = 'expired' and booking_id in (
      '00000000-0000-0000-000e-0000000000e1', '00000000-0000-0000-000e-0000000000e2',
      '00000000-0000-0000-000e-0000000000e5')
    order by booking_id$$,
  $$values ('00000000-0000-0000-000e-0000000000e1'::uuid, '{"reason": "sweeper"}'::jsonb),
    ('00000000-0000-0000-000e-0000000000e2'::uuid, '{"reason": "checkout_never_created"}'::jsonb),
    ('00000000-0000-0000-000e-0000000000e5'::uuid, '{"reason": "session_expired"}'::jsonb)$$,
  'exactly one expired {reason} event per released hold'
);
select results_eq(
  $$select stripe_checkout_session_id, status from public.payment
    where stripe_checkout_session_id in ('cs_e1', 'cs_e3', 'cs_e4', 'cs_e5', 'cs_u1')
    order by stripe_checkout_session_id$$,
  $$values ('cs_e1'::text, 'expired'::text), ('cs_e3', 'open'), ('cs_e4', 'paid'),
    ('cs_e5', 'expired'), ('cs_u1', 'expired')$$,
  'released holds and the already expired booking get their open payment expired'
);
select results_eq(
  $$select event_id, type, stripe_object_id, outcome, processed_at is not null
    from public.stripe_event where event_id like 'evt_bkexp_%' order by event_id$$,
  $$values ('evt_bkexp_e5'::text, 'checkout.session.expired'::text, 'cs_e5'::text,
      'released'::text, true),
    ('evt_bkexp_wrong', 'checkout.session.expired', 'cs_wrong', 'unknown_booking', true)$$,
  'the stripe_event rows store the outcome'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id in ('00000000-0000-0000-000e-0000000000e3',
      '00000000-0000-0000-000e-0000000000e4', '00000000-0000-0000-000e-0000000000a1')),
  0, 'already_done and unknown_booking write no booking event'
);

-- a late hold over a blocked date -----------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_bkexp_h1', 'cs_h1', '00000000-0000-0000-000e-0000000000b1'),
  'confirmed', 'a hold past its expiry with a blocked date overlap is confirmed'
);
select is(
  tests.apply_paid('evt_bkexp_h2', 'cs_h2', '00000000-0000-0000-000e-0000000000b2'),
  'confirmed', 'a hold past its expiry without overlap is confirmed'
);
reset role;
select results_eq(
  $$select booking_id, data ? 'booking_conflict_id', data ? 'reason' from public.booking_event
    where type = 'conflict' and booking_id in ('00000000-0000-0000-000e-0000000000b1',
      '00000000-0000-0000-000e-0000000000b2')$$,
  $$values ('00000000-0000-0000-000e-0000000000b1'::uuid, true, false)$$,
  'only the late hold over a blocked date gets one conflict event: an iCal conflict, no late_hold reason (#210)'
);
select is(
  (select count(*)::integer from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000e-0000000000b1'
      and kind <> 'host_booking_conflict'),
  2, 'the late hold over a blocked date still gets its two confirmation emails'
);

-- confirm_booking_from_sweeper on a due hold ---------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.confirm_booking_from_sweeper('00000000-0000-0000-000e-0000000000d1', 'cs_wrong', 'pi_s1',
    'ch_s1', 20000, 'EUR'),
  'unknown_booking', 'the sweeper confirm with another session is unknown_booking'
);
select is(
  public.confirm_booking_from_sweeper('00000000-0000-0000-000e-0000000000d1', 'cs_s1', 'pi_s1',
    null, 20000, 'EUR'),
  'confirmed', 'the sweeper confirms a due hold whose session is paid'
);
select is(
  tests.apply_paid('evt_bkexp_s1', 'cs_s1', '00000000-0000-0000-000e-0000000000d1'),
  'already_confirmed', 'the webhook event afterwards is already_confirmed'
);
select throws_ok(
  $$select public.confirm_booking_from_sweeper('00000000-0000-0000-000e-0000000000d1', 'cs_s1',
    null, null, 20000, 'EUR')$$,
  '22004', null, 'confirm_booking_from_sweeper without a payment intent raises 22004'
);
reset role;
select is(
  (select count(*)::integer from public.stripe_event where stripe_object_id = 'cs_s1'),
  1, 'the sweeper confirm writes no stripe_event row'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000d1' and type = 'paid'),
  1, 'the sweeper confirm writes one paid event'
);

-- late payment, nights free -------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_bkexp_f1_a', 'cs_f1', '00000000-0000-0000-000e-0000000000f1'),
  'reconfirmed', 'a late payment for an expired booking with free nights reconfirms it'
);
reset role;
select is(
  (select status from public.booking where id = '00000000-0000-0000-000e-0000000000f1'),
  'confirmed', 'reconfirmed: the booking is confirmed'
);
select isnt(
  (select confirmed_at from public.booking where id = '00000000-0000-0000-000e-0000000000f1'),
  null, 'reconfirmed: confirmed_at is set'
);
select results_eq(
  $$select status, stripe_payment_intent_id from public.payment
    where stripe_checkout_session_id = 'cs_f1'$$,
  $$values ('paid'::text, 'pi_evt_bkexp_f1_a'::text)$$,
  'reconfirmed: the payment is paid with the intent'
);
select results_eq(
  $$select type, data from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000f1'$$,
  $$values ('paid'::text, '{"payment_intent_id": "pi_evt_bkexp_f1_a", "amount_cents": 20000,
    "currency": "EUR", "late": true}'::jsonb)$$,
  'reconfirmed: exactly one paid {late: true} event'
);
select results_eq(
  $$select kind, dedupe_key from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000e-0000000000f1' order by kind$$,
  $$values
    ('guest_booking_confirmed'::text,
      'booking-confirmed-00000000-0000-0000-000e-0000000000f1'::text),
    ('host_new_booking', 'booking-host-new-00000000-0000-0000-000e-0000000000f1')$$,
  'reconfirmed: exactly the two confirmation outbox rows'
);
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_bkexp_f1_b', 'cs_f1', '00000000-0000-0000-000e-0000000000f1'),
  'already_confirmed', 'a second event after the reconfirm is already_confirmed'
);
reset role;
select is(
  (select outcome from public.stripe_event where event_id = 'evt_bkexp_f1_a'),
  'reconfirmed', 'reconfirmed is stored on stripe_event'
);

-- late payment, nights taken ----------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_bkexp_f2_a', 'cs_f2', '00000000-0000-0000-000e-0000000000f2'),
  'refund_required', 'a late payment whose nights another hold took is refund_required'
);
reset role;
select results_eq(
  $$select id, status from public.booking
    where id in ('00000000-0000-0000-000e-0000000000f2', '00000000-0000-0000-000e-0000000002f2')
    order by id$$,
  $$values ('00000000-0000-0000-000e-0000000000f2'::uuid, 'expired'::text),
    ('00000000-0000-0000-000e-0000000002f2'::uuid, 'hold')$$,
  'nights taken: the booking stays expired, the other guest keeps their hold'
);
select results_eq(
  $$select status, stripe_payment_intent_id from public.payment
    where stripe_checkout_session_id = 'cs_f2'$$,
  $$values ('refund_pending'::text, 'pi_evt_bkexp_f2_a'::text)$$,
  'nights taken: the payment is refund_pending with the intent'
);
select results_eq(
  $$select type, data from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000f2' order by id$$,
  $$values ('conflict'::text, '{"reason": "nights_taken"}'::jsonb),
    ('refund_requested', '{"payment_intent_id": "pi_evt_bkexp_f2_a", "amount_cents": 20000,
      "currency": "EUR", "reason": "nights_taken"}'::jsonb)$$,
  'nights taken: conflict {reason: nights_taken} then refund_requested'
);
select is(
  (select count(*)::integer from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000e-0000000000f2'
      and kind <> 'host_booking_conflict'),
  0, 'nights taken: no guest outbox row before the refund (host alerts: booking_conflict.test.sql)'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000002f2'),
  0, 'nights taken: the other booking gets no event'
);
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_bkexp_f2_b', 'cs_f2', '00000000-0000-0000-000e-0000000000f2'),
  'refund_required', 'a second event is refund_required again'
);
reset role;
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000f2'),
  2, 'the second event writes nothing new'
);

-- blocked dates and a cancelled booking ----------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_bkexp_f3', 'cs_f3', '00000000-0000-0000-000e-0000000000f3'),
  'refund_required', 'a late payment over a blocked date is refund_required'
);
select is(
  tests.apply_paid('evt_bkexp_f4', 'cs_f4', '00000000-0000-0000-000e-0000000000f4'),
  'reconfirmed', 'a blocked date starting on the check-out day does not count (''[)'')'
);
select is(
  tests.apply_paid('evt_bkexp_f5', 'cs_f5', '00000000-0000-0000-000e-0000000000f5'),
  'refund_required', 'a paid session of a cancelled booking is refund_required'
);
reset role;
select results_eq(
  $$select booking_id, data->>'reason' from public.booking_event
    where type = 'conflict' and booking_id in ('00000000-0000-0000-000e-0000000000f3',
      '00000000-0000-0000-000e-0000000000f4', '00000000-0000-0000-000e-0000000000f5')
    order by booking_id$$,
  $$values ('00000000-0000-0000-000e-0000000000f3'::uuid, 'blocked_date_overlap'::text),
    ('00000000-0000-0000-000e-0000000000f5'::uuid, 'booking_cancelled')$$,
  'the conflict events name the reason'
);
select results_eq(
  $$select id, status from public.booking
    where id in ('00000000-0000-0000-000e-0000000000f3', '00000000-0000-0000-000e-0000000000f4',
      '00000000-0000-0000-000e-0000000000f5')
    order by id$$,
  $$values ('00000000-0000-0000-000e-0000000000f3'::uuid, 'expired'::text),
    ('00000000-0000-0000-000e-0000000000f4'::uuid, 'confirmed'),
    ('00000000-0000-0000-000e-0000000000f5'::uuid, 'cancelled')$$,
  'only the booking with free nights is confirmed'
);

-- legacy payment_after_expiry rows through the sweeper ----------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.confirm_booking_from_sweeper('00000000-0000-0000-000e-000000000001', 'cs_g1', 'pi_g1',
    'ch_g1', 20000, 'EUR'),
  'reconfirmed', 'the sweeper reconfirms a legacy paid payment of an expired booking'
);
select is(
  public.confirm_booking_from_sweeper('00000000-0000-0000-000e-000000000002', 'cs_g2', 'pi_g2',
    'ch_g2', 20000, 'EUR'),
  'refund_required', 'a legacy paid payment whose nights are taken is refund_required'
);
reset role;
select is(
  (select count(*)::integer from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000e-000000000001'),
  2, 'legacy reconfirm: the two confirmation outbox rows'
);
select results_eq(
  $$select id, status from public.booking
    where id in ('00000000-0000-0000-000e-000000000001', '00000000-0000-0000-000e-000000000002',
      '00000000-0000-0000-000e-000000000b02')
    order by id$$,
  $$values ('00000000-0000-0000-000e-000000000001'::uuid, 'confirmed'::text),
    ('00000000-0000-0000-000e-000000000002'::uuid, 'expired'),
    ('00000000-0000-0000-000e-000000000b02'::uuid, 'confirmed')$$,
  'legacy: the free one is confirmed, the taken one stays expired, the other guest keeps theirs'
);
select results_eq(
  $$select stripe_checkout_session_id, status, stripe_payment_intent_id from public.payment
    where stripe_checkout_session_id in ('cs_g1', 'cs_g2') order by stripe_checkout_session_id$$,
  $$values ('cs_g1'::text, 'paid'::text, 'pi_g1'::text), ('cs_g2', 'refund_pending', 'pi_g2')$$,
  'legacy: the payments keep their intent'
);
select is_empty(
  $$select * from public.claim_unsettled_bookings(200)
    where booking_id in ('00000000-0000-0000-000e-000000000001',
      '00000000-0000-0000-000e-000000000002', '00000000-0000-0000-000e-0000000000f2')$$,
  'settled bookings are not claimed again'
);

-- mismatch --------------------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_bkexp_m1', 'cs_m1', '00000000-0000-0000-000e-0000000000c1', 19999),
  'refund_required', 'a paid session with another amount is refund_required'
);
select is(
  tests.apply_paid('evt_bkexp_e4mm', 'cs_e4', '00000000-0000-0000-000e-0000000000e4', 1),
  'unknown_booking', 'a mismatch on a payment that is not open is unknown_booking'
);
reset role;
select results_eq(
  $$select status, stripe_payment_intent_id from public.payment
    where stripe_checkout_session_id = 'cs_m1'$$,
  $$values ('refund_pending'::text, 'pi_evt_bkexp_m1'::text)$$,
  'mismatch: the payment is refund_pending with the intent'
);
select is(
  (select status from public.booking where id = '00000000-0000-0000-000e-0000000000c1'),
  'expired', 'mismatch: the hold is expired'
);
select results_eq(
  $$select type, data from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000c1' order by id$$,
  $$values
    ('payment_failed'::text, '{"reason": "mismatch", "checkout_session_id": "cs_m1"}'::jsonb),
    ('conflict', '{"reason": "payment_mismatch"}'::jsonb),
    ('refund_requested', '{"payment_intent_id": "pi_evt_bkexp_m1", "amount_cents": 19999,
      "currency": "EUR", "reason": "payment_mismatch"}'::jsonb),
    ('expired', '{"reason": "payment_mismatch"}'::jsonb)$$,
  'mismatch: payment_failed, conflict, refund_requested and expired events'
);
select results_eq(
  $$select status, stripe_payment_intent_id from public.payment
    where stripe_checkout_session_id = 'cs_e4'$$,
  $$values ('paid'::text, 'pi_e4'::text)$$,
  'a mismatch on a paid payment changes nothing'
);
select is(
  (select status from public.booking where id = '00000000-0000-0000-000e-0000000000e4'),
  'confirmed', 'a mismatch on a confirmed booking keeps it confirmed'
);

-- pending_booking_refund --------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select results_eq(
  $$select payment_id, payment_intent_id
    from public.pending_booking_refund('00000000-0000-0000-000e-0000000000f2')$$,
  $$select id, 'pi_evt_bkexp_f2_a'::text from public.payment
    where stripe_checkout_session_id = 'cs_f2'$$,
  'pending_booking_refund returns the refund_pending payment and its intent'
);
select is_empty(
  $$select * from public.pending_booking_refund('00000000-0000-0000-000e-0000000000f1')$$,
  'pending_booking_refund returns nothing for a paid payment'
);
select is_empty(
  $$select * from public.pending_booking_refund('00000000-0000-0000-000e-0000000000a9')$$,
  'pending_booking_refund returns nothing for a refunded payment'
);

-- record_booking_refund ---------------------------------------------------------------------------
select is(
  public.record_booking_refund(
    (select id from public.payment where stripe_checkout_session_id = 'cs_f2'), 're_f2'),
  'refunded', 'record_booking_refund records the refund'
);
select is(
  public.record_booking_refund(
    (select id from public.payment where stripe_checkout_session_id = 'cs_f2'), 're_f2'),
  'already_refunded', 'a second call is already_refunded'
);
select throws_ok(
  $$select public.record_booking_refund(
    (select id from public.payment where stripe_checkout_session_id = 'cs_f3'), 'ch_not_refund')$$,
  '22023', null, 'a refund id that is not re_ raises 22023'
);
select throws_ok(
  $$select public.record_booking_refund(
    (select id from public.payment where stripe_checkout_session_id = 'cs_f3'), 're_f2')$$,
  '23505', null, 'a refund id already on another payment raises 23505'
);
select throws_ok(
  $$select public.record_booking_refund(null, 're_x')$$,
  '22004', null, 'a null payment id raises 22004'
);
reset role;
select results_eq(
  $$select status, stripe_refund_id, refunded_at is not null from public.payment
    where stripe_checkout_session_id = 'cs_f2'$$,
  $$values ('refunded'::text, 're_f2'::text, true)$$,
  'the payment is refunded with the refund id and refunded_at'
);
select results_eq(
  $$select data from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000f2' and type = 'refunded'$$,
  $$values ('{"refund_id": "re_f2", "amount_cents": 20000, "currency": "EUR"}'::jsonb)$$,
  'exactly one refunded event'
);
select results_eq(
  $$select kind, dedupe_key, payload from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000e-0000000000f2'
      and kind <> 'host_booking_conflict'$$,
  $$values ('guest_booking_refunded'::text,
    'booking-refunded-00000000-0000-0000-000e-0000000000f2'::text,
    '{"booking_id": "00000000-0000-0000-000e-0000000000f2"}'::jsonb)$$,
  'exactly one guest_booking_refunded outbox row'
);

-- record_booking_refund_failure -------------------------------------------------------------------
select set_config('role', 'service_role', true);
select ok(
  public.record_booking_refund_failure('00000000-0000-0000-000e-0000000000f3'),
  'record_booking_refund_failure is true for a refund_pending payment'
);
select ok(
  not public.record_booking_refund_failure('00000000-0000-0000-000e-0000000000f2'),
  'record_booking_refund_failure is false once refunded'
);
reset role;
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000f3' and type = 'payment_failed'
      and data = '{"reason": "refund_failed"}'::jsonb),
  1, 'one payment_failed {reason: refund_failed} event'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000f2' and type = 'payment_failed'),
  0, 'no failure event for a refunded payment'
);

-- outbox_booking_refund_email ---------------------------------------------------------------------
select set_config('role', 'service_role', true);
select results_eq(
  $$select payment_status, guest_email, guest_name, unit_name, amount_cents, currency, stay_path
    from public.outbox_booking_refund_email('00000000-0000-0000-000e-0000000000f2')$$,
  $$values ('refunded'::text, 'guest-x@test.local'::text, 'Guest X'::text, 'Unit A'::text,
    20000::bigint, 'EUR'::text, '/stay/00000000-0000-0000-0002-00000000000a'::text)$$,
  'outbox_booking_refund_email returns the guest, unit, amount and unit page'
);
select results_eq(
  $$select start_date, end_date
    from public.outbox_booking_refund_email('00000000-0000-0000-000e-0000000000f2')$$,
  $$values (tests.local_day(16), tests.local_day(18))$$,
  'outbox_booking_refund_email returns the dates'
);
select is(
  (select payment_status
    from public.outbox_booking_refund_email('00000000-0000-0000-000e-0000000000f3')),
  'refund_pending', 'outbox_booking_refund_email returns a status that is not refunded'
);
select is_empty(
  $$select * from public.outbox_booking_refund_email('00000000-0000-0000-000e-0000000000ff')$$,
  'outbox_booking_refund_email returns no row for an unknown booking'
);
reset role;
select ok(
  not exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    cross join lateral unnest(p.proargnames) as arg (name)
    where n.nspname = 'public' and p.proname = 'outbox_booking_refund_email'
      and arg.name ~ 'stripe|intent|charge|refund_id|session'
  ),
  'outbox_booking_refund_email has no column holding a Stripe id'
);

-- grants ----------------------------------------------------------------------------------------
create temp table new_functions (signature text) on commit drop;
insert into new_functions values
  ('public.claim_expired_holds(integer)'),
  ('public.claim_unsettled_bookings(integer)'),
  ('public.release_booking_hold_system(uuid, text, text, text)'),
  ('public.confirm_booking_from_sweeper(uuid, text, text, text, bigint, text)'),
  ('public.pending_booking_refund(uuid)'),
  ('public.record_booking_refund(uuid, text, bigint, text)'),
  ('public.record_booking_refund_failure(uuid)'),
  ('public.outbox_booking_refund_email(uuid)'),
  ('private.apply_booking_payment(text, uuid, text, text, bigint, text)'),
  ('private.settle_late_payment(public.booking, uuid)');

select is_empty(
  $$select signature from new_functions
    where has_function_privilege('anon', signature, 'execute')
      or has_function_privilege('authenticated', signature, 'execute')$$,
  'anon and authenticated cannot execute any new function'
);
select is_empty(
  $$select signature from new_functions
    where not has_function_privilege('service_role', signature, 'execute')$$,
  'service_role can execute every new function'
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
select throws_ok($$select * from public.claim_expired_holds(1)$$, '42501', null,
  'an authenticated owner cannot claim expired holds');
select throws_ok($$select * from public.claim_unsettled_bookings(1)$$, '42501', null,
  'an authenticated owner cannot claim unsettled bookings');
select throws_ok(
  $$select public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e3', 'sweeper')$$,
  '42501', null, 'an authenticated owner cannot release a hold as the system');
select throws_ok(
  $$select public.confirm_booking_from_sweeper('00000000-0000-0000-000e-0000000000e3', 'cs_e3',
    'pi_owner', null, 20000, 'EUR')$$,
  '42501', null, 'an authenticated owner cannot confirm as the sweeper');
select throws_ok(
  $$select * from public.pending_booking_refund('00000000-0000-0000-000e-0000000000f3')$$,
  '42501', null, 'an authenticated owner cannot read a pending refund');
select throws_ok(
  $$select public.record_booking_refund(gen_random_uuid(), 're_owner')$$,
  '42501', null, 'an authenticated owner cannot record a refund');
select throws_ok(
  $$select public.record_booking_refund_failure('00000000-0000-0000-000e-0000000000f3')$$,
  '42501', null, 'an authenticated owner cannot record a refund failure');
select throws_ok(
  $$select * from public.outbox_booking_refund_email('00000000-0000-0000-000e-0000000000f2')$$,
  '42501', null, 'an authenticated owner cannot read the refund email context');
select tests.authenticate_as_anon();
select throws_ok($$select * from public.claim_expired_holds(1)$$, '42501', null,
  'anon cannot claim expired holds');
select throws_ok(
  $$select public.release_booking_hold_system('00000000-0000-0000-000e-0000000000e3', 'sweeper')$$,
  '42501', null, 'anon cannot release a hold');
select throws_ok(
  $$select public.record_booking_refund(gen_random_uuid(), 're_anon')$$,
  '42501', null, 'anon cannot record a refund');
select tests.clear_authentication();

-- constraints -------------------------------------------------------------------------------------
select col_is_unique('public', 'payment', array['stripe_refund_id'],
  'payment.stripe_refund_id is UNIQUE');
select col_is_unique('public', 'outbox', array['dedupe_key'], 'outbox.dedupe_key is UNIQUE');
select ok(
  exists (select 1 from pg_constraint where conname = 'payment_stripe_refund_id_key'),
  'payment_stripe_refund_id_key exists'
);
select lives_ok(
  $$update public.stripe_event set outcome = 'already_refunded' where event_id = 'evt_bkexp_f1_b'$$,
  'stripe_event_outcome_check accepts the new outcomes'
);
select lives_ok(
  $$update public.stripe_event set outcome = 'payment_after_expiry'
    where event_id = 'evt_bkexp_f1_b'$$,
  'stripe_event_outcome_check keeps payment_after_expiry for old rows'
);
select throws_ok(
  $$update public.stripe_event set outcome = 'nonsense' where event_id = 'evt_bkexp_f1_b'$$,
  '23514', null, 'stripe_event_outcome_check still refuses an unknown outcome'
);
select throws_ok(
  $$insert into public.outbox (tenant_id, kind, payload, dedupe_key) values
    ('00000000-0000-0000-0000-00000000000a', 'guest_booking_refunded',
      '{"booking_id": "00000000-0000-0000-000e-0000000000f2"}',
      'booking-refunded-00000000-0000-0000-000e-0000000000f2')$$,
  '23505', null, 'a second booking-refunded row of a booking is refused'
);
select ok(
  exists (select 1 from pg_indexes where indexname = 'payment_open_created_idx'),
  'payment_open_created_idx exists'
);

select * from finish();
rollback;
