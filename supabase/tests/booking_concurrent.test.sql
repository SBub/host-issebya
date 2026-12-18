-- public.booking under a real race (issue #160, D5): two sessions insert overlapping holds of one
-- unit at the same moment. The racer waits on the holder's uncommitted row and, once the holder
-- commits, gets 23P01 from booking_no_overlap: exactly one hold commits. An application pre-check
-- could not do this (both sessions would see the dates free).
--
-- LANDMINE: as in price_period_concurrent.test.sql, a second session cannot see this test
-- transaction's uncommitted rows, so the fixture is committed through a dblink session ('setup')
-- and removed at the end (and at the start, in case a previous run aborted): the tenant first (its
-- bookings cascade), then the auth user (booking_guest_id_fkey is restrict). Local Docker only; no
-- real data.

-- The dblink connection string. dblink connects from inside the db container, so it never reads
-- the client's PGHOST, PGPORT or PGPASSWORD (a host export such as PGHOST=127.0.0.1 PGPORT=54532
-- would point it at the container itself). Override with DBLINK_HOST, DBLINK_PORT,
-- DBLINK_PASSWORD; the defaults are this project's db container alias, 5432 and the local-only
-- Supabase CLI password.
\getenv dblink_host DBLINK_HOST
\getenv dblink_port DBLINK_PORT
\getenv dblink_password DBLINK_PASSWORD
\if :{?dblink_host} \else \set dblink_host supabase_db_host-issebya \endif
\if :{?dblink_port} \else \set dblink_port 5432 \endif
\if :{?dblink_password} \else \set dblink_password postgres \endif
\set dblink_conn 'host=' :dblink_host ' port=' :dblink_port ' dbname=postgres user=postgres password=' :dblink_password

begin;
create extension if not exists dblink with schema extensions;
select plan(4);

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

select extensions.dblink_connect('setup', :'dblink_conn');
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c9';
  delete from auth.users where id = '00000000-0000-0000-0000-0000000000c9'$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (id, name) values
    ('00000000-0000-0000-0000-0000000000c9', 'Booking race test');
  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-0000000000c9', '00000000-0000-0000-0000-0000000000c9',
      'Booking race property', 'Europe/Lisbon');
  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
  ) values
    ('00000000-0000-0000-0002-0000000000c9', '00000000-0000-0000-0000-0000000000c9',
      '00000000-0000-0000-0001-0000000000c9', 'room', 'Booking race unit', 2, 10000, 'EUR');
  select tests.create_user('00000000-0000-0000-0000-0000000000c9', 'booking-race@test.local');
  insert into public.guest (id, user_id, name) values
    ('00000000-0000-0000-0003-0000000000c9', '00000000-0000-0000-0000-0000000000c9',
      'Race Guest')$$
);

select extensions.dblink_connect('holder', :'dblink_conn');
select extensions.dblink_connect('racer', :'dblink_conn');
create temp table racer_pid on commit drop as
  select pid from extensions.dblink('racer', 'select pg_backend_pid()') as t (pid int);

create temp table outcome (step text primary key, result text) on commit drop;

-- The racer's insert of a hold [2030-07-02, 2030-07-05), as a function of its own session:
-- 'committed', or '23P01 <constraint>' when the exclusion constraint refuses it.
select extensions.dblink_exec(
  'racer',
  $q$create function pg_temp.try_insert() returns text
  language plpgsql
  as $fn$
  declare
    v_constraint text;
  begin
    insert into public.booking (
      tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
      hold_expires_at, nightly, total_cents, currency, client_request_id
    ) values ('00000000-0000-0000-0000-0000000000c9', '00000000-0000-0000-0002-0000000000c9',
      '00000000-0000-0000-0003-0000000000c9', '2030-07-02', '2030-07-05', 2, 'hold',
      now() + interval '30 minutes', '[{}, {}, {}]', 30000, 'EUR',
      '00000000-0000-0000-000c-0000000000c2');
    return 'committed';
  exception when exclusion_violation then
    get stacked diagnostics v_constraint = constraint_name;
    return '23P01 ' || v_constraint;
  end;
  $fn$$q$
);

-- The holder inserts a hold [2030-07-01, 2030-07-04) and keeps its transaction open.
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec(
  'holder',
  $$insert into public.booking (
      tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
      hold_expires_at, nightly, total_cents, currency, client_request_id
    ) values ('00000000-0000-0000-0000-0000000000c9', '00000000-0000-0000-0002-0000000000c9',
      '00000000-0000-0000-0003-0000000000c9', '2030-07-01', '2030-07-04', 2, 'hold',
      now() + interval '30 minutes', '[{}, {}, {}]', 30000, 'EUR',
      '00000000-0000-0000-000c-0000000000c1')$$
);

select extensions.dblink_send_query('racer', 'select pg_temp.try_insert()');
select pg_temp.wait_for_lock((select pid from racer_pid));
select extensions.dblink_exec('holder', 'commit');
insert into outcome values ('holder', 'committed');
insert into outcome
  select 'racer', result from extensions.dblink_get_result('racer') as t (result text);
-- dblink_get_result needs one more call to clear the connection for the next query.
select * from extensions.dblink_get_result('racer') as t (result text);

select is(
  (select result from outcome where step = 'holder'),
  'committed',
  'the first session commits its hold'
);
select ok(
  (select true from racer_pid),
  'the racer waited on the holder''s uncommitted row (wait_for_lock returned)'
);
select is(
  (select result from outcome where step = 'racer'),
  '23P01 booking_no_overlap',
  'the overlapping hold of the second session is refused by booking_no_overlap'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select start_date from public.booking
     where property_unit_id = ''00000000-0000-0000-0002-0000000000c9'''
  ) as t (start_date date)$$,
  $$values ('2030-07-01'::date)$$,
  'exactly one booking exists for the unit, the one that committed first'
);

select extensions.dblink_disconnect('racer');
select extensions.dblink_disconnect('holder');
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c9';
  delete from auth.users where id = '00000000-0000-0000-0000-0000000000c9'$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
