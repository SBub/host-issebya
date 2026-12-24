-- The hold sweeper's failure bookkeeping (issue #205, D2, D4, D5): booking_sweeper_failure (RLS on,
-- no policy, service role only, tenant isolation), record_sweeper_failure (counts, 1-hour skip
-- from 5 failures), clear_sweeper_failure, and the claims claim_expired_holds and
-- claim_unsettled_bookings (skip until retry_at, failing bookings last, sweeper_failures).
begin;
select plan(42);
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

-- A booking of unit A (tenant A) or unit B (tenant B), guest X or Y, two nights from day p_from.
create function tests.add_booking(
  p_id uuid,
  p_tenant text,
  p_status text,
  p_from integer,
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
$$;

-- The booking's open payment, 20000 EUR.
create function tests.add_payment(p_booking uuid, p_session text)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.payment (
    tenant_id, booking_id, stripe_checkout_session_id, amount_cents, currency
  )
  select k.tenant_id, k.id, p_session, 20000, 'EUR'
  from public.booking k where k.id = p_booking;
$$;

-- Fixture -------------------------------------------------------------------------------------
--   s1 hold due 30 min ago, open cs_sf1     s2 hold due 20 min ago, open cs_sf2
--   s3 hold due 10 min ago, no payment      u1, u2 expired, open cs_sfu1, cs_sfu2
--   b1 tenant B: hold due 15 min ago, open cs_sfb1 (one failure row)
select tests.add_booking('00000000-0000-0000-000f-0000000000a1', 'a', 'hold', 2,
  now() - interval '30 minutes');
select tests.add_booking('00000000-0000-0000-000f-0000000000a2', 'a', 'hold', 4,
  now() - interval '20 minutes');
select tests.add_booking('00000000-0000-0000-000f-0000000000a3', 'a', 'hold', 6,
  now() - interval '10 minutes');
select tests.add_booking('00000000-0000-0000-000f-0000000000c1', 'a', 'expired', 8);
select tests.add_booking('00000000-0000-0000-000f-0000000000c2', 'a', 'expired', 10);
select tests.add_booking('00000000-0000-0000-000f-0000000000b1', 'b', 'hold', 2,
  now() - interval '15 minutes');
select tests.add_payment('00000000-0000-0000-000f-0000000000a1', 'cs_sf1');
select tests.add_payment('00000000-0000-0000-000f-0000000000a2', 'cs_sf2');
select tests.add_payment('00000000-0000-0000-000f-0000000000c1', 'cs_sfu1');
select tests.add_payment('00000000-0000-0000-000f-0000000000c2', 'cs_sfu2');
select tests.add_payment('00000000-0000-0000-000f-0000000000b1', 'cs_sfb1');

create temp table fixture_ids on commit drop as
  select id from public.booking where id::text like '00000000-0000-0000-000f-%';
grant select on fixture_ids to service_role;

-- table -----------------------------------------------------------------------------------------
select has_table('public', 'booking_sweeper_failure', 'table booking_sweeper_failure exists');
select ok(
  (select relrowsecurity from pg_class where oid = 'public.booking_sweeper_failure'::regclass),
  'booking_sweeper_failure has RLS enabled'
);
select is_empty(
  $$select policyname from pg_policies
    where schemaname = 'public' and tablename = 'booking_sweeper_failure'$$,
  'booking_sweeper_failure has no policy (service role only)'
);
select col_is_pk('public', 'booking_sweeper_failure', array['booking_id'],
  'booking_sweeper_failure.booking_id is the primary key');

-- record_sweeper_failure --------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000f-0000000000a1',
    'StripeInvalidRequestError'),
  1, 'the first failure counts 1'
);
select is(
  (select retry_at from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000f-0000000000a1'),
  null, 'retry_at stays null after 1 failure'
);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000f-0000000000a1', 'StripeAPIError'), 2,
  'the second failure counts 2'
);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000f-0000000000a1', 'StripeAPIError'), 3,
  'the third failure counts 3'
);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000f-0000000000a1', 'StripeAPIError'), 4,
  'the fourth failure counts 4'
);
select is(
  (select retry_at from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000f-0000000000a1'),
  null, 'retry_at stays null after 4 failures'
);
select results_eq(
  $$select booking_id from public.claim_expired_holds(200)
    where booking_id = '00000000-0000-0000-000f-0000000000a1'$$,
  $$values ('00000000-0000-0000-000f-0000000000a1'::uuid)$$,
  'a hold with 4 failures is still claimed'
);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000f-0000000000a1', 'invalid_request_error'),
  5, 'the fifth failure counts 5'
);
select ok(
  (select retry_at between now() + interval '59 minutes' and now() + interval '61 minutes'
    from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000f-0000000000a1'),
  'after 5 failures retry_at is one hour ahead'
);
select results_eq(
  $$select tenant_id, failures, last_error_type from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000f-0000000000a1'$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, 5, 'invalid_request_error'::text)$$,
  'the row carries the booking''s tenant, the count and the last error type'
);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000f-0000000000ff', 'StripeAPIError'), 0,
  'an unknown booking counts 0'
);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000f-0000000000a2', repeat('x', 300)), 1,
  'a long error type is accepted'
);
select is(
  (select length(last_error_type) from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000f-0000000000a2'),
  100, 'a long error type is stored cut to 100 characters'
);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000f-0000000000a2', 'StripeAPIError'), 2,
  's2 has 2 failures'
);
select throws_ok(
  $$select public.record_sweeper_failure(null, 'StripeAPIError')$$,
  '22004', null, 'a null booking_id raises 22004'
);
reset role;
select is(
  (select count(*)::integer from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000f-0000000000ff'),
  0, 'an unknown booking gets no row'
);
select is(
  (select last_error_type from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000f-0000000000a2'),
  'StripeAPIError', 'last_error_type is the type of the last failure'
);

-- claim_expired_holds ---------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select results_eq(
  $$select booking_id, checkout_session_id, sweeper_failures from public.claim_expired_holds(200)
    where booking_id in (select id from fixture_ids)$$,
  $$values ('00000000-0000-0000-000f-0000000000a2'::uuid, 'cs_sf2'::text, 2),
    ('00000000-0000-0000-000f-0000000000b1'::uuid, 'cs_sfb1', 0),
    ('00000000-0000-0000-000f-0000000000a3'::uuid, null, 0)$$,
  'claim_expired_holds skips a hold whose retry_at is ahead and returns sweeper_failures'
);
reset role;
update public.booking_sweeper_failure set retry_at = now() - interval '1 minute'
  where booking_id = '00000000-0000-0000-000f-0000000000a1';
select set_config('role', 'service_role', true);
select results_eq(
  $$select booking_id, sweeper_failures from public.claim_expired_holds(200)
    where booking_id in (select id from fixture_ids)$$,
  $$values ('00000000-0000-0000-000f-0000000000a2'::uuid, 2),
    ('00000000-0000-0000-000f-0000000000b1'::uuid, 0),
    ('00000000-0000-0000-000f-0000000000a3'::uuid, 0),
    ('00000000-0000-0000-000f-0000000000a1'::uuid, 5)$$,
  'once retry_at is past the hold is claimed again, after the holds without a retry_at'
);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000f-0000000000a1', 'StripeAPIError'), 6,
  'a sixth failure counts 6'
);
select ok(
  (select retry_at > now() + interval '59 minutes' from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000f-0000000000a1'),
  'a failure after the skip skips the booking for another hour'
);

-- clear_sweeper_failure -------------------------------------------------------------------------
select lives_ok(
  $$select public.clear_sweeper_failure('00000000-0000-0000-000f-0000000000a1')$$,
  'clear_sweeper_failure runs'
);
select lives_ok(
  $$select public.clear_sweeper_failure('00000000-0000-0000-000f-0000000000ff')$$,
  'clear_sweeper_failure of a booking without a row is a no-op'
);
select results_eq(
  $$select booking_id, sweeper_failures from public.claim_expired_holds(200)
    where booking_id in (select id from fixture_ids)$$,
  $$values ('00000000-0000-0000-000f-0000000000a1'::uuid, 0),
    ('00000000-0000-0000-000f-0000000000a2'::uuid, 2),
    ('00000000-0000-0000-000f-0000000000b1'::uuid, 0),
    ('00000000-0000-0000-000f-0000000000a3'::uuid, 0)$$,
  'a cleared hold is back in its oldest-first place with 0 failures'
);
reset role;
select is(
  (select count(*)::integer from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000f-0000000000a1'),
  0, 'clear_sweeper_failure deletes the row'
);

-- claim_unsettled_bookings ----------------------------------------------------------------------
select set_config('role', 'service_role', true);
select public.record_sweeper_failure('00000000-0000-0000-000f-0000000000c1', 'StripeAPIError')
  from generate_series(1, 5);
select results_eq(
  $$select booking_id, checkout_session_id, payment_status, sweeper_failures
    from public.claim_unsettled_bookings(200)
    where booking_id in (select id from fixture_ids)$$,
  $$values ('00000000-0000-0000-000f-0000000000c2'::uuid, 'cs_sfu2'::text, 'open'::text, 0)$$,
  'claim_unsettled_bookings skips a booking whose retry_at is ahead'
);
reset role;
update public.booking_sweeper_failure set retry_at = now() - interval '1 minute'
  where booking_id = '00000000-0000-0000-000f-0000000000c1';
select set_config('role', 'service_role', true);
select results_eq(
  $$select booking_id, sweeper_failures from public.claim_unsettled_bookings(200)
    where booking_id in (select id from fixture_ids)$$,
  $$values ('00000000-0000-0000-000f-0000000000c2'::uuid, 0),
    ('00000000-0000-0000-000f-0000000000c1'::uuid, 5)$$,
  'once retry_at is past the booking is claimed again, last, with its failures'
);
reset role;

-- isolation and privileges ------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok($$select * from public.booking_sweeper_failure$$, '42501', null,
  'owner A cannot read booking_sweeper_failure');
select throws_ok(
  $$insert into public.booking_sweeper_failure (booking_id, tenant_id)
    values ('00000000-0000-0000-000f-0000000000a3', '00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'owner A cannot insert into booking_sweeper_failure');
select throws_ok($$update public.booking_sweeper_failure set failures = 0$$, '42501', null,
  'owner A cannot update booking_sweeper_failure');
select throws_ok($$delete from public.booking_sweeper_failure$$, '42501', null,
  'owner A cannot delete from booking_sweeper_failure');
select throws_ok(
  $$select public.record_sweeper_failure('00000000-0000-0000-000f-0000000000a3', 'x')$$,
  '42501', null, 'owner A cannot record a sweeper failure');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok($$select * from public.booking_sweeper_failure$$, '42501', null,
  'owner B cannot read booking_sweeper_failure (not even tenant B''s row)');
select throws_ok(
  $$select public.clear_sweeper_failure('00000000-0000-0000-000f-0000000000a2')$$,
  '42501', null, 'owner B cannot clear a sweeper failure');
select tests.authenticate_as_anon();
select throws_ok($$select * from public.booking_sweeper_failure$$, '42501', null,
  'anon cannot read booking_sweeper_failure');
select tests.clear_authentication();

create temp table new_functions (signature text) on commit drop;
insert into new_functions values
  ('public.record_sweeper_failure(uuid, text, text)'),
  ('public.clear_sweeper_failure(uuid)'),
  ('public.claim_expired_holds(integer)'),
  ('public.claim_unsettled_bookings(integer)');
select is_empty(
  $$select signature from new_functions
    where has_function_privilege('anon', signature, 'execute')
      or has_function_privilege('authenticated', signature, 'execute')$$,
  'anon and authenticated cannot execute the sweeper failure functions or the claims'
);
select is_empty(
  $$select signature from new_functions
    where not has_function_privilege('service_role', signature, 'execute')$$,
  'service_role can execute the sweeper failure functions and the claims'
);
select throws_ok(
  $$update public.booking_sweeper_failure set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where booking_id = '00000000-0000-0000-000f-0000000000a2'$$,
  null, null, 'tenant_id of a booking_sweeper_failure row never changes'
);

select * from finish();
rollback;
