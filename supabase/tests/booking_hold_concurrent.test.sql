-- create_booking_hold under real races (issue #162, D5):
-- 1. Two guests hold overlapping nights of one unit at once: the second waits on the unit row lock
--    and, once the first commits, fails with 23P01 booking_no_overlap. One live booking.
-- 2. A stale hold exists; one session's hold expires it while another session holds overlapping
--    nights: no deadlock, at most one live booking per night, exactly one expired event.
-- 3. A hold and an iCal import (sync_blocked_dates) of one unit serialize on the unit row, in both
--    orders. The import moves an existing blocked date (an update, which takes no foreign key lock
--    on the unit), so without the unit lock in sync_blocked_dates neither side would wait.
-- 4. A hold never waits on a key share lock of its guest (the lock a first chat message's
--    conversation insert takes), so it cannot deadlock with ensure_conversation (issue #217).
-- 5. Two holds of one guest on different units serialize on the guest row lock (for no key
--    update), so the second counts the first against the cap of 2 live holds: it waits, then is
--    refused with too_many_holds. Without that lock the cap could be overrun (issue #224).
--
-- LANDMINE: as in booking_concurrent.test.sql, a second session cannot see this test transaction's
-- uncommitted rows, so the fixture is committed through a dblink session ('setup') and removed at
-- the end (and at the start, in case a previous run aborted): the tenant first (its bookings,
-- events and feeds cascade), then the auth users. Local Docker only; no real data. The database
-- switch platform_setting.bookings_enabled (issue #197) is committed on through 'setup' too and
-- always set back to its default false at the end, never to a value read at the start: an aborted
-- run leaves it on, and the next run of this file turns it off at its end, so it never stays on
-- across runs (issue #217). yarn supabase db reset also restores it.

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
select plan(17);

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
  'setup', 'update public.platform_setting set bookings_enabled = true'
);
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c8';
  delete from auth.users where id in (
    '00000000-0000-0000-0000-0000000c8001', '00000000-0000-0000-0000-0000000c8002')$$
);
-- A ready tenant, one unit with one fresh feed holding blocked date race-0 at day 80, a second unit
-- without feeds (fresh, for case 5), two guests, and a stale hold of guest 2 over [day 30, day 33).
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (
      id, name, stripe_account_id, stripe_account_transfers_active, stripe_account_payouts_enabled
    ) values ('00000000-0000-0000-0000-0000000000c8', 'Hold race test', 'acct_test_c8', true, true);
  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-0000000000c8', '00000000-0000-0000-0000-0000000000c8',
      'Hold race property', 'Europe/Lisbon');
  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
  ) values
    ('00000000-0000-0000-0002-0000000000c8', '00000000-0000-0000-0000-0000000000c8',
      '00000000-0000-0000-0001-0000000000c8', 'room', 'Hold race unit', 2, 10000, 'EUR'),
    ('00000000-0000-0000-0002-0000000001c8', '00000000-0000-0000-0000-0000000000c8',
      '00000000-0000-0000-0001-0000000000c8', 'room', 'Hold race unit 2', 2, 10000, 'EUR');
  insert into public.ical_feed (
    id, tenant_id, property_unit_id, source, url, next_sync_at, last_success_at
  ) values
    ('00000000-0000-0000-0009-0000000000c8', '00000000-0000-0000-0000-0000000000c8',
      '00000000-0000-0000-0002-0000000000c8', 'airbnb', 'https://example.test/race.ics',
      '2100-01-01 00:00:00+00', now());
  insert into public.blocked_date (
    tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
  ) values
    ('00000000-0000-0000-0000-0000000000c8', '00000000-0000-0000-0002-0000000000c8',
      '00000000-0000-0000-0009-0000000000c8', 'race-0',
      (now() at time zone 'Europe/Lisbon')::date + 80,
      (now() at time zone 'Europe/Lisbon')::date + 81);
  select tests.create_user('00000000-0000-0000-0000-0000000c8001', 'hold-race-1@test.local');
  select tests.create_user('00000000-0000-0000-0000-0000000c8002', 'hold-race-2@test.local');
  insert into public.guest (id, user_id, name) values
    ('00000000-0000-0000-0003-0000000c8001', '00000000-0000-0000-0000-0000000c8001', 'Race 1'),
    ('00000000-0000-0000-0003-0000000c8002', '00000000-0000-0000-0000-0000000c8002', 'Race 2');
  insert into public.booking (
    id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    hold_expires_at, nightly, total_cents, currency, client_request_id
  ) values ('00000000-0000-0000-000b-0000000000c8', '00000000-0000-0000-0000-0000000000c8',
    '00000000-0000-0000-0002-0000000000c8', '00000000-0000-0000-0003-0000000c8002',
    (now() at time zone 'Europe/Lisbon')::date + 30, (now() at time zone 'Europe/Lisbon')::date + 33,
    2, 'hold', now() - interval '1 minute', '[{}, {}, {}]', 30000, 'EUR', gen_random_uuid())$$
);

select extensions.dblink_connect('holder', :'dblink_conn');
select extensions.dblink_connect('racer', :'dblink_conn');
select extensions.dblink_connect('importer', :'dblink_conn');
create temp table pids on commit drop as
  select 'racer' as name, pid
    from extensions.dblink('racer', 'select pg_backend_pid()') as t (pid int)
  union all
  select 'importer', pid
    from extensions.dblink('importer', 'select pg_backend_pid()') as t (pid int);

-- The racer's hold as a guest user, in its own statement, on p_unit (the first unit by default):
-- 'created', '23P01 <constraint>' or '<sqlstate> <message>'.
select extensions.dblink_exec(
  'racer',
  $q$create function pg_temp.try_hold(
    p_user uuid, p_from integer, p_to integer,
    p_unit uuid default '00000000-0000-0000-0002-0000000000c8'
  ) returns text
  language plpgsql
  as $fn$
  declare
    v_state text;
    v_constraint text;
    v_message text;
    v_today date := (now() at time zone 'Europe/Lisbon')::date;
  begin
    perform tests.authenticate_as(p_user);
    begin
      perform 1 from public.create_booking_hold(p_unit,
        v_today + p_from, v_today + p_to, 2, gen_random_uuid());
      return 'created';
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_constraint = constraint_name,
        v_message = message_text;
      if v_state = '23P01' then
        return '23P01 ' || v_constraint;
      end if;
      return v_state || ' ' || v_message;
    end;
  end;
  $fn$$q$
);

-- The importer's apply: race-0 moved to [day p_from, day p_to).
select extensions.dblink_exec(
  'importer',
  $q$create function pg_temp.import(p_from integer, p_to integer) returns text
  language sql
  as $fn$
    select s.status from public.sync_blocked_dates(
      '00000000-0000-0000-0009-0000000000c8',
      pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'uid', 'race-0',
        'start', (now() at time zone 'Europe/Lisbon')::date + p_from,
        'end', (now() at time zone 'Europe/Lisbon')::date + p_to)),
      null, null,
      (select f.sync_version from public.ical_feed f
        where f.id = '00000000-0000-0000-0009-0000000000c8')
    ) s;
  $fn$$q$
);

-- Case 1: two guests, overlapping nights --------------------------------------------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder',
  $q$do $d$ begin perform tests.authenticate_as('00000000-0000-0000-0000-0000000c8001'); end $d$ $q$);
select extensions.dblink_exec(
  'holder',
  $q$do $d$ begin perform 1 from public.create_booking_hold('00000000-0000-0000-0002-0000000000c8',
    (now() at time zone 'Europe/Lisbon')::date + 10, (now() at time zone 'Europe/Lisbon')::date + 13,
    2, gen_random_uuid()); end $d$ $q$
);
select extensions.dblink_send_query('racer',
  $$select pg_temp.try_hold('00000000-0000-0000-0000-0000000c8002', 11, 14)$$);
select pg_temp.wait_for_lock((select pid from pids where name = 'racer'));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'case1', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select ok(true, 'case 1: the second hold waited on the first one''s unit lock');
select is(
  (select result from outcome where step = 'case1'),
  '23P01 booking_no_overlap',
  'case 1: the second hold is refused by booking_no_overlap once the first commits'
);
select is(
  (select n from extensions.dblink(
    'setup',
    $$select count(*)::integer from public.booking
      where property_unit_id = '00000000-0000-0000-0002-0000000000c8' and status = 'hold'
        and start_date < (now() at time zone 'Europe/Lisbon')::date + 14
        and end_date > (now() at time zone 'Europe/Lisbon')::date + 10$$
  ) as t (n integer)),
  1,
  'case 1: exactly one live booking exists for the nights'
);

-- Case 2: a stale hold, its expiry and a concurrent hold ----------------------------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder',
  $q$do $d$ begin perform tests.authenticate_as('00000000-0000-0000-0000-0000000c8001'); end $d$ $q$);
select extensions.dblink_exec(
  'holder',
  $q$do $d$ begin perform 1 from public.create_booking_hold('00000000-0000-0000-0002-0000000000c8',
    (now() at time zone 'Europe/Lisbon')::date + 30, (now() at time zone 'Europe/Lisbon')::date + 32,
    2, gen_random_uuid()); end $d$ $q$
);
select extensions.dblink_send_query('racer',
  $$select pg_temp.try_hold('00000000-0000-0000-0000-0000000c8002', 31, 34)$$);
select pg_temp.wait_for_lock((select pid from pids where name = 'racer'));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'case2', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select is(
  (select result from outcome where step = 'case2'),
  '23P01 booking_no_overlap',
  'case 2: both sessions finish (no deadlock); the second is refused by booking_no_overlap'
);
select is(
  (select n from extensions.dblink(
    'setup',
    $$select count(*)::integer from public.booking
      where property_unit_id = '00000000-0000-0000-0002-0000000000c8'
        and status in ('hold', 'confirmed')
        and start_date < (now() at time zone 'Europe/Lisbon')::date + 34
        and end_date > (now() at time zone 'Europe/Lisbon')::date + 30$$
  ) as t (n integer)),
  1,
  'case 2: one live booking holds the nights'
);
select is(
  (select status from extensions.dblink(
    'setup',
    $$select status from public.booking where id = '00000000-0000-0000-000b-0000000000c8'$$
  ) as t (status text)),
  'expired',
  'case 2: the stale hold is expired'
);
select is(
  (select n from extensions.dblink(
    'setup',
    $$select count(*)::integer from public.booking_event
      where booking_id = '00000000-0000-0000-000b-0000000000c8' and type = 'expired'$$
  ) as t (n integer)),
  1,
  'case 2: the stale hold has exactly one expired event'
);

-- Guest 1's holds of cases 1 and 2 stop being live, so case 3a's hold stays within the per-guest
-- cap of 2 live holds (issue #197).
select extensions.dblink_exec(
  'setup',
  $$update public.booking set hold_expires_at = now() - interval '1 second'
    where guest_id = '00000000-0000-0000-0003-0000000c8001' and status = 'hold'$$
);

-- Case 3a: a hold holds the unit lock; an import of the same nights waits --------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder',
  $q$do $d$ begin perform tests.authenticate_as('00000000-0000-0000-0000-0000000c8001'); end $d$ $q$);
select extensions.dblink_exec(
  'holder',
  $q$do $d$ begin perform 1 from public.create_booking_hold('00000000-0000-0000-0002-0000000000c8',
    (now() at time zone 'Europe/Lisbon')::date + 50, (now() at time zone 'Europe/Lisbon')::date + 52,
    2, gen_random_uuid()); end $d$ $q$
);
select extensions.dblink_send_query('importer', 'select pg_temp.import(50, 52)');
select pg_temp.wait_for_lock((select pid from pids where name = 'importer'));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'case3a', result from extensions.dblink_get_result('importer') as t (result text);
select * from extensions.dblink_get_result('importer') as t (result text);

select ok(true, 'case 3a: the import waited on the hold''s unit lock');
select is(
  (select result from outcome where step = 'case3a'),
  'applied',
  'case 3a: the import applies after the hold commits'
);
select is(
  (select n from extensions.dblink(
    'setup',
    $$select count(*)::integer from public.blocked_date
      where ical_feed_id = '00000000-0000-0000-0009-0000000000c8'
        and start_date = (now() at time zone 'Europe/Lisbon')::date + 50$$
  ) as t (n integer)),
  1,
  'case 3a: the imported dates are stored'
);

-- Case 3b: an import holds the unit lock; a hold of the same nights waits, then is refused -------
select extensions.dblink_exec('importer', 'begin');
select extensions.dblink_exec('importer', 'do $d$ begin perform pg_temp.import(60, 62); end $d$');
select extensions.dblink_send_query('racer',
  $$select pg_temp.try_hold('00000000-0000-0000-0000-0000000c8002', 60, 62)$$);
select pg_temp.wait_for_lock((select pid from pids where name = 'racer'));
select extensions.dblink_exec('importer', 'commit');
insert into outcome
  select 'case3b', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select ok(true, 'case 3b: the hold waited on the import''s unit lock');
select is(
  (select result from outcome where step = 'case3b'),
  'P0001 unavailable',
  'case 3b: after the import commits, the hold is refused as unavailable'
);
select is(
  (select n from extensions.dblink(
    'setup',
    $$select count(*)::integer from public.booking
      where property_unit_id = '00000000-0000-0000-0002-0000000000c8'
        and status = 'hold'
        and start_date = (now() at time zone 'Europe/Lisbon')::date + 60$$
  ) as t (n integer)),
  0,
  'case 3b: no hold exists over the imported nights'
);

-- Guest 2's live holds stop being live, so case 4 stays within the per-guest cap.
select extensions.dblink_exec(
  'setup',
  $$update public.booking set hold_expires_at = now() - interval '1 second'
    where guest_id = '00000000-0000-0000-0003-0000000c8002' and status = 'hold'$$
);

-- Case 4: another session holds key share on the guest row; the hold never waits on it ---------
select extensions.dblink_exec('holder', 'begin');
select * from extensions.dblink('holder',
  $$select 1 from public.guest where id = '00000000-0000-0000-0003-0000000c8002' for key share$$)
  as t (n integer);
select extensions.dblink_exec('racer', $$set lock_timeout = '3s'$$);
insert into outcome
  select 'case4', result from extensions.dblink('racer',
    $$select pg_temp.try_hold('00000000-0000-0000-0000-0000000c8002', 70, 72)$$) as t (result text);
select extensions.dblink_exec('holder', 'rollback');
select extensions.dblink_exec('racer', 'reset lock_timeout');

select is(
  (select result from outcome where step = 'case4'),
  'created',
  'case 4: a hold never waits on a key share lock of its guest (no deadlock with a first chat message)'
);

-- Case 5: two holds of one guest on different units serialize on the guest row ----------------
-- Guest 2 still has case 4's live hold (1 live). The holder's hold of guest 2 on unit 1 is the
-- second; the racer's hold of guest 2 on unit 2 takes a different unit lock, so only the guest
-- lock makes it wait.
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder',
  $q$do $d$ begin perform tests.authenticate_as('00000000-0000-0000-0000-0000000c8002'); end $d$ $q$);
select extensions.dblink_exec(
  'holder',
  $q$do $d$ begin perform 1 from public.create_booking_hold('00000000-0000-0000-0002-0000000000c8',
    (now() at time zone 'Europe/Lisbon')::date + 74, (now() at time zone 'Europe/Lisbon')::date + 76,
    2, gen_random_uuid()); end $d$ $q$
);
select extensions.dblink_send_query('racer',
  $$select pg_temp.try_hold('00000000-0000-0000-0000-0000000c8002', 76, 78,
    '00000000-0000-0000-0002-0000000001c8')$$);
select pg_temp.wait_for_lock((select pid from pids where name = 'racer'));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'case5', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select ok(true, 'case 5: two holds of one guest on different units serialize on the guest row');
select is(
  (select result from outcome where step = 'case5'),
  'P0001 too_many_holds',
  'case 5: once the first commits, the second hold counts it and is refused with too_many_holds'
);
select is(
  (select n from extensions.dblink(
    'setup',
    $$select count(*)::integer from public.booking
      where guest_id = '00000000-0000-0000-0003-0000000c8002' and status = 'hold'
        and hold_expires_at > now()$$
  ) as t (n integer)),
  2,
  'case 5: the guest has exactly 2 live holds (the cap is not overrun)'
);

select extensions.dblink_disconnect('importer');
select extensions.dblink_disconnect('racer');
select extensions.dblink_disconnect('holder');
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c8';
  delete from auth.users where id in (
    '00000000-0000-0000-0000-0000000c8001', '00000000-0000-0000-0000-0000000c8002')$$
);
select extensions.dblink_exec(
  'setup', 'update public.platform_setting set bookings_enabled = false'
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
