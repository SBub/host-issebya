-- claim_due_transfers under a real race (issue #165, D5): two transfer job runs at once never
-- claim the same booking. Session a claims two of three due bookings and keeps its transaction
-- (and the booking row locks) open; session b skips the locked rows and claims only the third.
-- After a commits, nothing is left to claim. Three distinct bookings, no duplicate.
--
-- LANDMINE: as in booking_payment_concurrent.test.sql, a second session cannot see this test
-- transaction's uncommitted rows, so the fixture is committed through a dblink session ('setup')
-- and removed at the end (and at the start, in case a previous run aborted): the tenant (its
-- bookings, payments and events cascade), then the auth user. Local Docker only; no real data.

-- The dblink connection string: see booking_concurrent.test.sql.
\getenv dblink_host DBLINK_HOST
\getenv dblink_port DBLINK_PORT
\getenv dblink_password DBLINK_PASSWORD
\if :{?dblink_host} \else \set dblink_host supabase_db_host-issebya \endif
\if :{?dblink_port} \else \set dblink_port 5432 \endif
\if :{?dblink_password} \else \set dblink_password postgres \endif
\set dblink_conn 'host=' :dblink_host ' port=' :dblink_port ' dbname=postgres user=postgres password=' :dblink_password

begin;
create extension if not exists dblink with schema extensions;
select plan(5);

create temp table claims (session text, booking_id uuid) on commit drop;

select extensions.dblink_connect('setup', :'dblink_conn');
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000cb';
  delete from auth.users where id = '00000000-0000-0000-0000-0000000cb001'$$
);
-- A tenant with a ready account, one unit, one guest and three confirmed, paid bookings whose
-- check-out day has come.
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (id, name, stripe_account_id, stripe_account_transfers_active)
    values ('00000000-0000-0000-0000-0000000000cb', 'Transfer race test', 'acct_race_cb', true);
  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-0000000000cb', '00000000-0000-0000-0000-0000000000cb',
      'Transfer race property', 'Europe/Lisbon');
  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
  ) values
    ('00000000-0000-0000-0002-0000000000cb', '00000000-0000-0000-0000-0000000000cb',
      '00000000-0000-0000-0001-0000000000cb', 'room', 'Transfer race unit', 2, 10000, 'EUR');
  select tests.create_user('00000000-0000-0000-0000-0000000cb001', 'transfer-race-1@test.local');
  insert into public.guest (id, user_id, name) values
    ('00000000-0000-0000-0003-0000000cb001', '00000000-0000-0000-0000-0000000cb001', 'Race 1');
  insert into public.booking (
    id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    nightly, total_cents, platform_fee_cents, currency, client_request_id
  )
  select ('00000000-0000-0000-000b-0000000cb00' || n)::uuid,
    '00000000-0000-0000-0000-0000000000cb', '00000000-0000-0000-0002-0000000000cb',
    '00000000-0000-0000-0003-0000000cb001',
    (now() at time zone 'Europe/Lisbon')::date - 10 * n - 2,
    (now() at time zone 'Europe/Lisbon')::date - 10 * n,
    2, 'confirmed', '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid()
  from generate_series(1, 3) as n;
  insert into public.payment (
    tenant_id, booking_id, stripe_checkout_session_id, stripe_payment_intent_id,
    stripe_charge_id, amount_cents, currency, status, paid_at
  )
  select '00000000-0000-0000-0000-0000000000cb', ('00000000-0000-0000-000b-0000000cb00' || n)::uuid,
    'cs_race_cb' || n, 'pi_race_cb' || n, 'ch_race_cb' || n, 20000, 'EUR', 'paid', now()
  from generate_series(1, 3) as n$$
);

select extensions.dblink_connect('a', :'dblink_conn');
select extensions.dblink_connect('b', :'dblink_conn');

-- Session a claims two bookings and keeps its transaction open.
select extensions.dblink_exec('a', 'begin');
select extensions.dblink_exec('a', 'set local role service_role');
insert into claims
  select 'a', booking_id from extensions.dblink(
    'a',
    $$select booking_id from public.claim_due_transfers(2, '00000000-0000-0000-0000-0000000000cb')$$
  ) as t (booking_id uuid);

-- Session b claims while a still holds its rows.
select extensions.dblink_exec('b', 'set role service_role');
insert into claims
  select 'b', booking_id from extensions.dblink(
    'b',
    $$select booking_id from public.claim_due_transfers(50, '00000000-0000-0000-0000-0000000000cb')$$
  ) as t (booking_id uuid);

select is(
  (select count(*)::integer from claims where session = 'a'), 2, 'session a claims two bookings'
);
select results_eq(
  $$select booking_id from claims where session = 'b'$$,
  $$select k.id from (values ('00000000-0000-0000-000b-0000000cb001'::uuid),
      ('00000000-0000-0000-000b-0000000cb002'::uuid),
      ('00000000-0000-0000-000b-0000000cb003'::uuid)) as k (id)
    where k.id not in (select booking_id from claims where session = 'a')$$,
  'session b skips the rows a holds and claims only the third booking'
);

select extensions.dblink_exec('a', 'commit');
insert into claims
  select 'b2', booking_id from extensions.dblink(
    'b',
    $$select booking_id from public.claim_due_transfers(50, '00000000-0000-0000-0000-0000000000cb')$$
  ) as t (booking_id uuid);

select is(
  (select count(*)::integer from claims where session = 'b2'), 0,
  'after a commits nothing is left to claim'
);
select is(
  (select count(distinct booking_id)::integer from claims), 3, 'three distinct bookings were claimed'
);
select is(
  (select count(*)::integer from claims), 3, 'no booking was claimed twice'
);

select extensions.dblink_disconnect('b');
select extensions.dblink_disconnect('a');
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000cb';
  delete from auth.users where id = '00000000-0000-0000-0000-0000000cb001'$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
