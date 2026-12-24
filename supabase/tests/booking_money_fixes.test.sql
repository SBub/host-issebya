-- M4.5 money fixes (issue #205, #203; D2, D4, D5, D6): a late payment over a dead hold reconfirms
-- (private.expire_stale_unit_holds), a late payment after check-in or for a tenant that cannot take
-- bookings is refunded (check_in_passed, bookings_off), refund_requested carries its reason, the
-- refund of a booking-id mismatch belongs to the payment's booking (booking_of_checkout_session),
-- record_booking_refund stores Stripe's amount and currency, outbox_booking_refund_email returns
-- them with the reason, and grants.
begin;
select plan(46);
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

-- The service role's call of apply_booking_payment_event, 20000 EUR.
create function tests.apply_paid(p_event_id text, p_session text, p_booking uuid)
returns text
language sql
volatile
set search_path = ''
as $$
  select public.apply_booking_payment_event(
    p_event_id, 'checkout.session.completed', now(), p_session, p_booking,
    'pi_' || p_event_id, 'ch_' || p_event_id, 20000, 'EUR'
  );
$$;

-- A booking of unit A (tenant A, guest X) or unit B (tenant B, guest Y), two nights from day
-- p_from, with an open payment p_session of 20000 EUR.
create function tests.add_booking(
  p_id uuid,
  p_tenant text,
  p_status text,
  p_from integer,
  p_session text,
  p_hold_expires_at timestamptz default null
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
    p_id,
    ('00000000-0000-0000-0000-00000000000' || p_tenant)::uuid,
    ('00000000-0000-0000-0002-00000000000' || p_tenant)::uuid,
    case p_tenant when 'a' then '00000000-0000-0000-0003-0000000000d1'::uuid
      else '00000000-0000-0000-0003-0000000000d2'::uuid end,
    tests.local_day(p_from), tests.local_day(p_from + 2), 2, p_status, p_hold_expires_at,
    '[{}, {}]', 20000, 'EUR', gen_random_uuid()
  );
  insert into public.payment (
    tenant_id, booking_id, stripe_checkout_session_id, amount_cents, currency
  ) values (
    ('00000000-0000-0000-0000-00000000000' || p_tenant)::uuid, p_id, p_session, 20000, 'EUR'
  );
$$;

grant usage on schema tests to service_role;
grant execute on function tests.apply_paid(text, text, uuid) to service_role;
grant execute on function tests.local_day(integer) to service_role;

create function tests.payment_id(p_session text)
returns uuid
language sql
stable
set search_path = ''
as $$
  select p.id from public.payment p where p.stripe_checkout_session_id = p_session;
$$;
grant execute on function tests.payment_id(text) to service_role;

-- Fixture -------------------------------------------------------------------------------------
-- Tenant A can take bookings; tenant B cannot.
--   e1 expired [10, 12), open cs_mf_e1; h1 dead hold over the same nights (due 5 min ago)
--   e2 expired [14, 16), open cs_mf_e2; h2 live hold over the same nights
--   e3 expired [-1, 1), open cs_mf_e3 (check-in yesterday)
--   c1 cancelled [20, 22), open cs_mf_c1
--   k1 live hold [24, 26), open cs_mf_k1; k2 live hold [28, 30), open cs_mf_k2 (mismatch #203)
--   p1 expired [32, 34), refund_pending cs_mf_p1, with a conflict reason and a refund_requested
--      without one (a row written before issue #205)
--   bb tenant B: expired [10, 12), open cs_mf_bb
update public.tenant
  set stripe_account_id = 'acct_test_a',
    stripe_account_transfers_active = true,
    stripe_account_payouts_enabled = true
  where id = '00000000-0000-0000-0000-00000000000a';

select tests.add_booking('00000000-0000-0000-00ff-0000000000e1', 'a', 'expired', 10, 'cs_mf_e1');
select tests.add_booking('00000000-0000-0000-00ff-0000000000a1', 'a', 'hold', 10, 'cs_mf_h1',
  now() - interval '5 minutes');
select tests.add_booking('00000000-0000-0000-00ff-0000000000e2', 'a', 'expired', 14, 'cs_mf_e2');
select tests.add_booking('00000000-0000-0000-00ff-0000000000a2', 'a', 'hold', 14, 'cs_mf_h2',
  now() + interval '30 minutes');
select tests.add_booking('00000000-0000-0000-00ff-0000000000e3', 'a', 'expired', -1, 'cs_mf_e3');
select tests.add_booking('00000000-0000-0000-00ff-0000000000c1', 'a', 'cancelled', 20, 'cs_mf_c1');
select tests.add_booking('00000000-0000-0000-00ff-0000000000b1', 'a', 'hold', 24, 'cs_mf_k1',
  now() + interval '30 minutes');
select tests.add_booking('00000000-0000-0000-00ff-0000000000b2', 'a', 'hold', 28, 'cs_mf_k2',
  now() + interval '30 minutes');
select tests.add_booking('00000000-0000-0000-00ff-0000000000f1', 'a', 'expired', 32, 'cs_mf_p1');
select tests.add_booking('00000000-0000-0000-00ff-0000000000bb', 'b', 'expired', 10, 'cs_mf_bb');

update public.payment set status = 'refund_pending', stripe_payment_intent_id = 'pi_mf_p1'
  where stripe_checkout_session_id = 'cs_mf_p1';
insert into public.booking_event (tenant_id, booking_id, type, data) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-00ff-0000000000f1', 'conflict',
    '{"reason": "nights_taken"}'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-00ff-0000000000f1',
    'refund_requested', '{"payment_intent_id": "pi_mf_p1", "amount_cents": 20000,
      "currency": "EUR"}');

-- late payment over a dead hold ---------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_mf_e1', 'cs_mf_e1', '00000000-0000-0000-00ff-0000000000e1'),
  'reconfirmed', 'a late payment whose nights only a dead hold blocks is reconfirmed'
);
reset role;
select results_eq(
  $$select id, status from public.booking
    where id in ('00000000-0000-0000-00ff-0000000000e1', '00000000-0000-0000-00ff-0000000000a1')
    order by id$$,
  $$values ('00000000-0000-0000-00ff-0000000000a1'::uuid, 'expired'::text),
    ('00000000-0000-0000-00ff-0000000000e1'::uuid, 'confirmed')$$,
  'dead hold: the dead hold is expired, the late booking confirmed'
);
select results_eq(
  $$select type, data from public.booking_event
    where booking_id = '00000000-0000-0000-00ff-0000000000a1'$$,
  $$values ('expired'::text, '{"reason": "hold_expired"}'::jsonb)$$,
  'dead hold: exactly one expired {reason: hold_expired} event'
);
select is(
  (select status from public.payment where stripe_checkout_session_id = 'cs_mf_h1'),
  'open', 'dead hold: its open payment stays open for the sweeper'
);
select results_eq(
  $$select id, status from public.booking
    where id in ('00000000-0000-0000-00ff-0000000000a2', '00000000-0000-0000-00ff-0000000000b1',
      '00000000-0000-0000-00ff-0000000000b2')
    order by id$$,
  $$values ('00000000-0000-0000-00ff-0000000000a2'::uuid, 'hold'::text),
    ('00000000-0000-0000-00ff-0000000000b1'::uuid, 'hold'),
    ('00000000-0000-0000-00ff-0000000000b2'::uuid, 'hold')$$,
  'dead hold: live holds of the unit are untouched'
);

-- late payment over a live hold ---------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_mf_e2', 'cs_mf_e2', '00000000-0000-0000-00ff-0000000000e2'),
  'refund_required', 'a late payment whose nights a live hold took is refund_required'
);
reset role;
select results_eq(
  $$select type, data from public.booking_event
    where booking_id = '00000000-0000-0000-00ff-0000000000e2' order by id$$,
  $$values ('conflict'::text, '{"reason": "nights_taken"}'::jsonb),
    ('refund_requested', '{"payment_intent_id": "pi_evt_mf_e2", "amount_cents": 20000,
      "currency": "EUR", "reason": "nights_taken"}'::jsonb)$$,
  'live hold: conflict {reason: nights_taken} and refund_requested {reason: nights_taken}'
);

-- check-in passed -------------------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_mf_e3', 'cs_mf_e3', '00000000-0000-0000-00ff-0000000000e3'),
  'refund_required', 'a late payment after the check-in day is refund_required'
);
reset role;
select is(
  (select status from public.booking where id = '00000000-0000-0000-00ff-0000000000e3'),
  'expired', 'check-in passed: the booking stays expired'
);
select is(
  (select status from public.payment where stripe_checkout_session_id = 'cs_mf_e3'),
  'refund_pending', 'check-in passed: the payment is refund_pending'
);
select results_eq(
  $$select type, data ->> 'reason' from public.booking_event
    where booking_id = '00000000-0000-0000-00ff-0000000000e3' order by id$$,
  $$values ('conflict'::text, 'check_in_passed'::text), ('refund_requested', 'check_in_passed')$$,
  'check-in passed: conflict and refund_requested carry reason check_in_passed'
);

-- tenant cannot take bookings -----------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_mf_bb', 'cs_mf_bb', '00000000-0000-0000-00ff-0000000000bb'),
  'refund_required', 'a late payment for a tenant that cannot take bookings is refund_required'
);
reset role;
select is(
  (select status from public.booking where id = '00000000-0000-0000-00ff-0000000000bb'),
  'expired', 'bookings off: the booking stays expired'
);
select results_eq(
  $$select type, data ->> 'reason' from public.booking_event
    where booking_id = '00000000-0000-0000-00ff-0000000000bb' order by id$$,
  $$values ('conflict'::text, 'bookings_off'::text), ('refund_requested', 'bookings_off')$$,
  'bookings off: conflict and refund_requested carry reason bookings_off'
);
select results_eq(
  $$select payload ->> 'booking_id' from public.outbox
    where kind = 'host_booking_conflict' and payload ->> 'booking_id' in (
      '00000000-0000-0000-00ff-0000000000e3', '00000000-0000-0000-00ff-0000000000bb')
    order by 1$$,
  $$values ('00000000-0000-0000-00ff-0000000000bb'::text),
    ('00000000-0000-0000-00ff-0000000000e3')$$,
  'the two new conflict reasons alert the host'
);

-- cancelled booking ---------------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_mf_c1', 'cs_mf_c1', '00000000-0000-0000-00ff-0000000000c1'),
  'refund_required', 'a paid session of a cancelled booking is refund_required'
);
reset role;
select is(
  (select data ->> 'reason' from public.booking_event
    where booking_id = '00000000-0000-0000-00ff-0000000000c1' and type = 'refund_requested'),
  'booking_cancelled', 'cancelled: refund_requested carries reason booking_cancelled'
);

-- booking-id mismatch (#203) ------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  tests.apply_paid('evt_mf_k', 'cs_mf_k1', '00000000-0000-0000-00ff-0000000000b2'),
  'refund_required', 'a session paid with another booking in its metadata is refund_required'
);
select is(
  public.booking_of_checkout_session('cs_mf_k1'),
  '00000000-0000-0000-00ff-0000000000b1'::uuid,
  'booking_of_checkout_session names the booking that owns the session''s payment'
);
select is(
  public.booking_of_checkout_session('cs_mf_unknown'), null,
  'booking_of_checkout_session is null for an unknown session'
);
select results_eq(
  $$select payment_id, payment_intent_id
    from public.pending_booking_refund('00000000-0000-0000-00ff-0000000000b1')$$,
  $$values (tests.payment_id('cs_mf_k1'), 'pi_evt_mf_k'::text)$$,
  'the refund is pending on the payment''s booking'
);
select is_empty(
  $$select * from public.pending_booking_refund('00000000-0000-0000-00ff-0000000000b2')$$,
  'the metadata booking has nothing to refund'
);
reset role;
select is(
  (select data ->> 'reason' from public.booking_event
    where booking_id = '00000000-0000-0000-00ff-0000000000b1' and type = 'refund_requested'),
  'payment_mismatch', 'mismatch: refund_requested carries reason payment_mismatch'
);
select is(
  (select status from public.payment where stripe_checkout_session_id = 'cs_mf_k2'),
  'open', 'mismatch: the metadata booking''s payment is untouched'
);

-- record_booking_refund -----------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.record_booking_refund(tests.payment_id('cs_mf_e2'), 're_mf_e2', 19000, 'eur'),
  'refunded', 'record_booking_refund records the refund with Stripe''s amount'
);
select is(
  public.record_booking_refund(tests.payment_id('cs_mf_c1'), 're_mf_c1'),
  'refunded', 'the two-argument form still records the refund'
);
select throws_ok(
  $$select public.record_booking_refund(tests.payment_id('cs_mf_e3'), 're_mf_bad', 100, 'euro')$$,
  '22023', null, 'a currency that is not three letters raises 22023'
);
select throws_ok(
  $$select public.record_booking_refund(tests.payment_id('cs_mf_e3'), 're_mf_bad', -1, 'EUR')$$,
  '22023', null, 'a negative amount raises 22023'
);
select throws_ok(
  $$select public.record_booking_refund(tests.payment_id('cs_mf_e3'), null, 100, 'EUR')$$,
  '22004', null, 'a null refund id raises 22004'
);
reset role;
select results_eq(
  $$select data from public.booking_event
    where booking_id = '00000000-0000-0000-00ff-0000000000e2' and type = 'refunded'$$,
  $$values ('{"refund_id": "re_mf_e2", "amount_cents": 19000, "currency": "EUR"}'::jsonb)$$,
  'the refunded event stores Stripe''s amount and the uppercased currency'
);
select results_eq(
  $$select data from public.booking_event
    where booking_id = '00000000-0000-0000-00ff-0000000000c1' and type = 'refunded'$$,
  $$values ('{"refund_id": "re_mf_c1", "amount_cents": 20000, "currency": "EUR"}'::jsonb)$$,
  'without an amount the refunded event stores the payment''s'
);
select is(
  (select status from public.payment where stripe_checkout_session_id = 'cs_mf_e3'),
  'refund_pending', 'a refused record changes nothing'
);

-- outbox_booking_refund_email -----------------------------------------------------------------------
select set_config('role', 'service_role', true);
select results_eq(
  $$select payment_status, amount_cents, currency, reason
    from public.outbox_booking_refund_email('00000000-0000-0000-00ff-0000000000e2')$$,
  $$values ('refunded'::text, 19000::bigint, 'EUR'::text, 'nights_taken'::text)$$,
  'the refund email shows Stripe''s amount and the reason nights_taken'
);
select results_eq(
  $$select amount_cents, reason
    from public.outbox_booking_refund_email('00000000-0000-0000-00ff-0000000000c1')$$,
  $$values (20000::bigint, 'booking_cancelled'::text)$$,
  'a cancelled booking: the payment''s amount and the reason booking_cancelled'
);
select results_eq(
  $$select payment_status, amount_cents, reason
    from public.outbox_booking_refund_email('00000000-0000-0000-00ff-0000000000b1')$$,
  $$values ('refund_pending'::text, 20000::bigint, 'payment_mismatch'::text)$$,
  'before the refund: the payment''s amount and the reason payment_mismatch'
);
select is(
  (select reason from public.outbox_booking_refund_email('00000000-0000-0000-00ff-0000000000e3')),
  'check_in_passed', 'the reason check_in_passed'
);
select is(
  (select reason from public.outbox_booking_refund_email('00000000-0000-0000-00ff-0000000000bb')),
  'bookings_off', 'the reason bookings_off'
);
select is(
  (select reason from public.outbox_booking_refund_email('00000000-0000-0000-00ff-0000000000f1')),
  'nights_taken', 'a refund_requested without a reason falls back to the conflict''s reason'
);
select is(
  (select reason from public.outbox_booking_refund_email('00000000-0000-0000-00ff-0000000000e1')),
  null, 'a booking without a refund has no reason'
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
  ('public.booking_of_checkout_session(text)'),
  ('public.record_booking_refund(uuid, text, bigint, text)'),
  ('public.outbox_booking_refund_email(uuid)'),
  ('private.expire_stale_unit_holds(uuid)'),
  ('private.settle_late_payment(public.booking, uuid)'),
  ('private.apply_booking_payment(text, uuid, text, text, bigint, text)');
select is_empty(
  $$select signature from new_functions
    where has_function_privilege('anon', signature, 'execute')
      or has_function_privilege('authenticated', signature, 'execute')$$,
  'anon and authenticated cannot execute any changed function'
);
select is_empty(
  $$select signature from new_functions
    where not has_function_privilege('service_role', signature, 'execute')$$,
  'service_role can execute every changed function'
);
select hasnt_function('public', 'record_booking_refund', array['uuid', 'text'],
  'the two-argument record_booking_refund is gone (the defaults serve its callers)');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok($$select public.booking_of_checkout_session('cs_mf_k1')$$, '42501', null,
  'an authenticated owner cannot resolve a session''s booking');
select throws_ok(
  $$select public.record_booking_refund(gen_random_uuid(), 're_owner', 1, 'EUR')$$,
  '42501', null, 'an authenticated owner cannot record a refund');
select tests.authenticate_as_anon();
select throws_ok($$select public.booking_of_checkout_session('cs_mf_k1')$$, '42501', null,
  'anon cannot resolve a session''s booking');
select tests.clear_authentication();

select * from finish();
rollback;
