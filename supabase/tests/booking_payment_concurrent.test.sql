-- apply_booking_payment_event under a real race (issue #163, D2, D5): two different Stripe event
-- ids for the same paid Checkout session at once. The holder confirms and keeps the booking row
-- locked; the racer waits on that lock and, once the holder commits, is already_confirmed. One paid
-- event, one pair of outbox rows.
--
-- LANDMINE: as in booking_hold_concurrent.test.sql, a second session cannot see this test
-- transaction's uncommitted rows, so the fixture is committed through a dblink session ('setup')
-- and removed at the end (and at the start, in case a previous run aborted): the stripe_event rows,
-- the tenant (its bookings, payments, events and outbox rows cascade), then the auth user. Local
-- Docker only; no real data.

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
select plan(7);

-- Waits until the backend pid waits on a lock; raises after about 10 s so a broken setup fails
-- instead of hanging.
create function pg_temp.wait_for_lock(target int) returns void
language plpgsql
as $$
begin
  for i in 1..200 loop
    perform pg_stat_clear_snapshot();
    if exists (
      select 1 from pg_stat_activity a where a.pid = target and a.wait_event_type = 'Lock'
    ) then
      return;
    end if;
    perform pg_sleep(0.05);
  end loop;
  raise exception 'backend % never waited on a lock', target;
end;
$$;

create temp table outcome (step text primary key, result text) on commit drop;

select extensions.dblink_connect('setup', :'dblink_conn');
select extensions.dblink_exec(
  'setup',
  $$delete from public.stripe_event where event_id like 'evt_bkrace_%';
  delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c9';
  delete from auth.users where id = '00000000-0000-0000-0000-0000000c9001'$$
);
-- A tenant, one unit, one guest, one hold over [day 10, day 12) and its open payment.
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (id, name)
    values ('00000000-0000-0000-0000-0000000000c9', 'Payment race test');
  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-0000000000c9', '00000000-0000-0000-0000-0000000000c9',
      'Payment race property', 'Europe/Lisbon');
  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
  ) values
    ('00000000-0000-0000-0002-0000000000c9', '00000000-0000-0000-0000-0000000000c9',
      '00000000-0000-0000-0001-0000000000c9', 'room', 'Payment race unit', 2, 10000, 'EUR');
  select tests.create_user('00000000-0000-0000-0000-0000000c9001', 'payment-race-1@test.local');
  insert into public.guest (id, user_id, name) values
    ('00000000-0000-0000-0003-0000000c9001', '00000000-0000-0000-0000-0000000c9001', 'Race 1');
  insert into public.booking (
    id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    hold_expires_at, nightly, total_cents, currency, client_request_id
  ) values ('00000000-0000-0000-000b-0000000000c9', '00000000-0000-0000-0000-0000000000c9',
    '00000000-0000-0000-0002-0000000000c9', '00000000-0000-0000-0003-0000000c9001',
    (now() at time zone 'Europe/Lisbon')::date + 10, (now() at time zone 'Europe/Lisbon')::date + 12,
    2, 'hold', now() + interval '30 minutes', '[{}, {}]', 20000, 'EUR', gen_random_uuid());
  insert into public.payment (
    tenant_id, booking_id, stripe_checkout_session_id, amount_cents, currency
  ) values ('00000000-0000-0000-0000-0000000000c9', '00000000-0000-0000-000b-0000000000c9',
    'cs_race_c9', 20000, 'EUR')$$
);

select extensions.dblink_connect('holder', :'dblink_conn');
select extensions.dblink_connect('racer', :'dblink_conn');
create temp table pids on commit drop as
  select 'racer' as name, pid
    from extensions.dblink('racer', 'select pg_backend_pid()') as t (pid int);

-- The holder confirms with evt_bkrace_a and keeps its transaction (and the booking row lock) open.
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
insert into outcome
  select 'holder', result from extensions.dblink(
    'holder',
    $$select public.apply_booking_payment_event('evt_bkrace_a', 'checkout.session.completed',
      now(), 'cs_race_c9', '00000000-0000-0000-000b-0000000000c9', 'pi_bkrace_a', 'ch_bkrace_a',
      20000, 'EUR')$$
  ) as t (result text);

-- The racer sends a second event id for the same session and waits on the booking row.
select extensions.dblink_exec('racer', 'set role service_role');
select extensions.dblink_send_query(
  'racer',
  $$select public.apply_booking_payment_event('evt_bkrace_b', 'checkout.session.completed',
    now(), 'cs_race_c9', '00000000-0000-0000-000b-0000000000c9', 'pi_bkrace_b', 'ch_bkrace_b',
    20000, 'EUR')$$
);
select pg_temp.wait_for_lock((select pid from pids where name = 'racer'));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'racer', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select ok(true, 'the second event waited on the first one''s booking row lock');
select results_eq(
  $$select step, result from outcome order by step$$,
  $$values ('holder'::text, 'confirmed'::text), ('racer', 'already_confirmed')$$,
  'the holder confirms; the racer is already_confirmed'
);
select is(
  (select status from extensions.dblink(
    'setup',
    $$select status from public.booking where id = '00000000-0000-0000-000b-0000000000c9'$$
  ) as t (status text)),
  'confirmed',
  'the booking is confirmed'
);
select is(
  (select n from extensions.dblink(
    'setup',
    $$select count(*)::integer from public.booking_event
      where booking_id = '00000000-0000-0000-000b-0000000000c9' and type = 'paid'$$
  ) as t (n integer)),
  1,
  'exactly one paid event'
);
select is(
  (select n from extensions.dblink(
    'setup',
    $$select count(*)::integer from public.outbox
      where tenant_id = '00000000-0000-0000-0000-0000000000c9'$$
  ) as t (n integer)),
  2,
  'exactly two outbox rows'
);
select is(
  (select pi from extensions.dblink(
    'setup',
    $$select stripe_payment_intent_id from public.payment
      where stripe_checkout_session_id = 'cs_race_c9'$$
  ) as t (pi text)),
  'pi_bkrace_a',
  'the payment keeps the holder''s payment intent'
);
select results_eq(
  $$select event_id, outcome, processed from extensions.dblink(
    'setup',
    $q$select event_id, outcome, processed_at is not null from public.stripe_event
      where event_id like 'evt_bkrace_%' order by event_id$q$
  ) as t (event_id text, outcome text, processed boolean)$$,
  $$values ('evt_bkrace_a'::text, 'confirmed'::text, true),
    ('evt_bkrace_b', 'already_confirmed', true)$$,
  'both stripe_event rows are processed with their outcomes'
);

select extensions.dblink_disconnect('racer');
select extensions.dblink_disconnect('holder');
select extensions.dblink_exec(
  'setup',
  $$delete from public.stripe_event where event_id like 'evt_bkrace_%';
  delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c9';
  delete from auth.users where id = '00000000-0000-0000-0000-0000000c9001'$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
