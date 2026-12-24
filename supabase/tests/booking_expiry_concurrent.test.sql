-- The two lanes under real races (issue #164, D5):
-- (a) Release and late confirm of one booking. The release holds the booking row; the confirm
--     waits and, once the release commits, reconfirms (the nights are free). In the reverse order
--     the release waits on the confirm and is already_done. Never a paid payment on an expired
--     booking.
-- (b) Reconfirm and a new overlapping hold. The hold holds the unit row; the reconfirm waits and,
--     once the hold commits, is refund_required. In the reverse order the hold waits on the
--     reconfirm and fails with 23P01 booking_no_overlap. One live booking for the nights.
-- (c) claim_expired_holds skips the booking rows another session claimed.
--
-- LANDMINE: as in booking_payment_concurrent.test.sql, a second session cannot see this test
-- transaction's uncommitted rows, so the fixture is committed through a dblink session ('setup')
-- and removed at the end (and at the start, in case a previous run aborted): the stripe_event rows,
-- the tenant (its bookings, payments, events and outbox rows cascade), then the auth users. Local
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
select plan(14);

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

-- One row of the committed state, read through the setup session.
create function pg_temp.remote_text(p_sql text) returns text
language sql
as $$
  select t.v from extensions.dblink('setup', p_sql) as t (v text);
$$;

select extensions.dblink_connect('setup', :'dblink_conn');
select extensions.dblink_exec(
  'setup',
  $$delete from public.stripe_event where event_id like 'evt_bkexprace_%';
  delete from public.tenant where id = '00000000-0000-0000-0000-0000000000ca';
  delete from auth.users where id in ('00000000-0000-0000-0000-0000000ca001',
    '00000000-0000-0000-0000-0000000ca002')$$
);
-- A tenant that can take bookings, two units, two guests. Guest 1's bookings, each with an open
-- payment (a2, c1 and c2 on unit 2, so a late payment's stale hold expiry on unit 1 leaves them):
--   a1 hold due 5 min ago [day 10, day 12)   a2 hold due 5 min ago [day 14, day 16)
--   b1 expired [day 20, day 22)              b2 expired [day 30, day 32)
--   c1, c2 holds due 5 min ago [day 40, 42), [day 44, 46) for the claim race
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (
    id, name, stripe_account_id, stripe_account_transfers_active, stripe_account_payouts_enabled
  ) values ('00000000-0000-0000-0000-0000000000ca', 'Expiry race test', 'acct_test_ca', true,
    true);
  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-0000000000ca', '00000000-0000-0000-0000-0000000000ca',
      'Expiry race property', 'Europe/Lisbon');
  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
  ) values
    ('00000000-0000-0000-0002-0000000000ca', '00000000-0000-0000-0000-0000000000ca',
      '00000000-0000-0000-0001-0000000000ca', 'room', 'Expiry race unit', 2, 10000, 'EUR'),
    ('00000000-0000-0000-0002-0000000001ca', '00000000-0000-0000-0000-0000000000ca',
      '00000000-0000-0000-0001-0000000000ca', 'room', 'Expiry race unit 2', 2, 10000, 'EUR');
  select tests.create_user('00000000-0000-0000-0000-0000000ca001', 'expiry-race-1@test.local');
  select tests.create_user('00000000-0000-0000-0000-0000000ca002', 'expiry-race-2@test.local');
  insert into public.guest (id, user_id, name) values
    ('00000000-0000-0000-0003-0000000ca001', '00000000-0000-0000-0000-0000000ca001', 'Race 1'),
    ('00000000-0000-0000-0003-0000000ca002', '00000000-0000-0000-0000-0000000ca002', 'Race 2');
  insert into public.booking (
    id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    hold_expires_at, nightly, total_cents, currency, client_request_id
  )
  select ('00000000-0000-0000-000b-0000000ca' || v.suffix)::uuid,
    '00000000-0000-0000-0000-0000000000ca', v.unit_id::uuid,
    '00000000-0000-0000-0003-0000000ca001',
    (now() at time zone 'Europe/Lisbon')::date + v.day,
    (now() at time zone 'Europe/Lisbon')::date + v.day + 2,
    2, v.status, case when v.status = 'hold' then now() - interval '5 minutes' end,
    '[{}, {}]', 20000, 'EUR', gen_random_uuid()
  from (values
    ('0a1', 10, 'hold', '00000000-0000-0000-0002-0000000000ca'),
    ('0a2', 14, 'hold', '00000000-0000-0000-0002-0000000001ca'),
    ('0b1', 20, 'expired', '00000000-0000-0000-0002-0000000000ca'),
    ('0b2', 30, 'expired', '00000000-0000-0000-0002-0000000000ca'),
    ('0c1', 40, 'hold', '00000000-0000-0000-0002-0000000001ca'),
    ('0c2', 44, 'hold', '00000000-0000-0000-0002-0000000001ca')
  ) as v (suffix, day, status, unit_id);
  insert into public.payment (
    tenant_id, booking_id, stripe_checkout_session_id, amount_cents, currency
  )
  select '00000000-0000-0000-0000-0000000000ca', k.id, 'cs_bkexprace_' || right(k.id::text, 3),
    20000, 'EUR'
  from public.booking k where k.tenant_id = '00000000-0000-0000-0000-0000000000ca'$$
);

select extensions.dblink_connect('holder', :'dblink_conn');
select extensions.dblink_connect('racer', :'dblink_conn');
create temp table pids on commit drop as
  select 'racer' as name, pid
    from extensions.dblink('racer', 'select pg_backend_pid()') as t (pid int);
select extensions.dblink_exec('racer', 'set role service_role');

-- The racer's overlapping hold for guest 2 (as create_booking_hold inserts it under the unit
-- lock), in its own statement: 'created', '23P01 <constraint>' or '<sqlstate> <message>'.
select extensions.dblink_exec(
  'racer',
  $q$create function pg_temp.try_overlap(p_day integer) returns text
  language plpgsql
  as $fn$
  declare
    v_state text;
    v_constraint text;
    v_message text;
  begin
    perform 1 from public.property_unit pu
      where pu.id = '00000000-0000-0000-0002-0000000000ca' for update;
    insert into public.booking (
      tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
      hold_expires_at, nightly, total_cents, currency, client_request_id
    ) values ('00000000-0000-0000-0000-0000000000ca', '00000000-0000-0000-0002-0000000000ca',
      '00000000-0000-0000-0003-0000000ca002',
      (now() at time zone 'Europe/Lisbon')::date + p_day,
      (now() at time zone 'Europe/Lisbon')::date + p_day + 2,
      2, 'hold', now() + interval '30 minutes', '[{}, {}]', 20000, 'EUR', gen_random_uuid());
    return 'created';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_constraint = constraint_name,
      v_message = message_text;
    if v_state = '23P01' then
      return '23P01 ' || v_constraint;
    end if;
    return v_state || ' ' || v_message;
  end;
  $fn$$q$
);

-- (a) release first, then the late confirm ------------------------------------------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
insert into outcome
  select 'a1_release', result from extensions.dblink(
    'holder',
    $$select public.release_booking_hold_system('00000000-0000-0000-000b-0000000ca0a1', 'sweeper')$$
  ) as t (result text);
select extensions.dblink_send_query(
  'racer',
  $$select public.apply_booking_payment_event('evt_bkexprace_a1', 'checkout.session.completed',
    now(), 'cs_bkexprace_0a1', '00000000-0000-0000-000b-0000000ca0a1', 'pi_bkexprace_a1', null,
    20000, 'EUR')$$
);
select pg_temp.wait_for_lock((select pid from pids where name = 'racer'));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'a1_confirm', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select results_eq(
  $$select step, result from outcome where step like 'a1_%' order by step$$,
  $$values ('a1_confirm'::text, 'reconfirmed'::text), ('a1_release', 'released')$$,
  '(a) the release commits first; the waiting confirm reconfirms'
);
select is(
  pg_temp.remote_text($$select k.status || '/' || p.status from public.booking k
    join public.payment p on p.booking_id = k.id
    where k.id = '00000000-0000-0000-000b-0000000ca0a1'$$),
  'confirmed/paid',
  '(a) the booking is confirmed with its payment paid'
);

-- (a) confirm first, then the release -----------------------------------------------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
insert into outcome
  select 'a2_confirm', result from extensions.dblink(
    'holder',
    $$select public.apply_booking_payment_event('evt_bkexprace_a2', 'checkout.session.completed',
      now(), 'cs_bkexprace_0a2', '00000000-0000-0000-000b-0000000ca0a2', 'pi_bkexprace_a2', null,
      20000, 'EUR')$$
  ) as t (result text);
select extensions.dblink_send_query(
  'racer',
  $$select public.release_booking_hold_system('00000000-0000-0000-000b-0000000ca0a2', 'sweeper')$$
);
select pg_temp.wait_for_lock((select pid from pids where name = 'racer'));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'a2_release', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select results_eq(
  $$select step, result from outcome where step like 'a2_%' order by step$$,
  $$values ('a2_confirm'::text, 'confirmed'::text), ('a2_release', 'already_done')$$,
  '(a) the confirm commits first; the waiting release is already_done'
);
select is(
  pg_temp.remote_text($$select k.status || '/' || p.status from public.booking k
    join public.payment p on p.booking_id = k.id
    where k.id = '00000000-0000-0000-000b-0000000ca0a2'$$),
  'confirmed/paid',
  '(a) the booking stays confirmed with its payment paid'
);
select is(
  pg_temp.remote_text($$select count(*)::text from public.booking k
    join public.payment p on p.booking_id = k.id
    where k.tenant_id = '00000000-0000-0000-0000-0000000000ca'
      and k.status = 'expired' and p.status = 'paid'$$),
  '0',
  '(a) never a paid payment on an expired booking'
);

-- (b) a new overlapping hold first, then the reconfirm -------------------------------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
select extensions.dblink_exec(
  'holder',
  $q$do $d$ begin perform 1 from public.property_unit
    where id = '00000000-0000-0000-0002-0000000000ca' for update; end $d$ $q$
);
select extensions.dblink_exec(
  'holder',
  $$insert into public.booking (
    tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    hold_expires_at, nightly, total_cents, currency, client_request_id
  ) values ('00000000-0000-0000-0000-0000000000ca', '00000000-0000-0000-0002-0000000000ca',
    '00000000-0000-0000-0003-0000000ca002', (now() at time zone 'Europe/Lisbon')::date + 21,
    (now() at time zone 'Europe/Lisbon')::date + 23, 2, 'hold', now() + interval '30 minutes',
    '[{}, {}]', 20000, 'EUR', gen_random_uuid())$$
);
select extensions.dblink_send_query(
  'racer',
  $$select public.apply_booking_payment_event('evt_bkexprace_b1', 'checkout.session.completed',
    now(), 'cs_bkexprace_0b1', '00000000-0000-0000-000b-0000000ca0b1', 'pi_bkexprace_b1', null,
    20000, 'EUR')$$
);
select pg_temp.wait_for_lock((select pid from pids where name = 'racer'));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'b1_reconfirm', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select is(
  (select result from outcome where step = 'b1_reconfirm'),
  'refund_required',
  '(b) the reconfirm waits on the unit lock and, once the new hold commits, is refund_required'
);
select is(
  pg_temp.remote_text($$select k.status || '/' || p.status from public.booking k
    join public.payment p on p.booking_id = k.id
    where k.id = '00000000-0000-0000-000b-0000000ca0b1'$$),
  'expired/refund_pending',
  '(b) the late booking stays expired with its payment refund_pending'
);
select is(
  pg_temp.remote_text($$select count(*)::text from public.booking
    where property_unit_id = '00000000-0000-0000-0002-0000000000ca'
      and status in ('hold', 'confirmed')
      and start_date < (now() at time zone 'Europe/Lisbon')::date + 23
      and end_date > (now() at time zone 'Europe/Lisbon')::date + 20$$),
  '1',
  '(b) exactly one live booking holds the nights'
);

-- (b) the reconfirm first, then a new overlapping hold -------------------------------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
insert into outcome
  select 'b2_reconfirm', result from extensions.dblink(
    'holder',
    $$select public.apply_booking_payment_event('evt_bkexprace_b2', 'checkout.session.completed',
      now(), 'cs_bkexprace_0b2', '00000000-0000-0000-000b-0000000ca0b2', 'pi_bkexprace_b2', null,
      20000, 'EUR')$$
  ) as t (result text);
select extensions.dblink_send_query('racer', $$select pg_temp.try_overlap(31)$$);
select pg_temp.wait_for_lock((select pid from pids where name = 'racer'));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'b2_hold', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select results_eq(
  $$select step, result from outcome where step like 'b2_%' order by step$$,
  $$values ('b2_hold'::text, '23P01 booking_no_overlap'::text), ('b2_reconfirm', 'reconfirmed')$$,
  '(b) the reconfirm commits first; the waiting hold fails with 23P01 booking_no_overlap'
);
select is(
  pg_temp.remote_text($$select count(*)::text from public.booking
    where property_unit_id = '00000000-0000-0000-0002-0000000000ca'
      and status in ('hold', 'confirmed')
      and start_date < (now() at time zone 'Europe/Lisbon')::date + 33
      and end_date > (now() at time zone 'Europe/Lisbon')::date + 30$$),
  '1',
  '(b) exactly one live booking holds the reconfirmed nights'
);

-- (c) claim_expired_holds with skip locked -------------------------------------------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
create temp table claimed on commit drop as
  select 'holder' as who, booking_id from extensions.dblink(
    'holder',
    $$select booking_id from public.claim_expired_holds(1)
      where booking_id::text like '00000000-0000-0000-000b-0000000ca0c%'$$
  ) as t (booking_id uuid);
insert into claimed
  select 'racer', booking_id from extensions.dblink(
    'racer',
    $$select booking_id from public.claim_expired_holds(200)
      where booking_id::text like '00000000-0000-0000-000b-0000000ca0c%'$$
  ) as t (booking_id uuid);
select extensions.dblink_exec('holder', 'commit');

select is(
  (select count(*)::integer from claimed where who = 'holder'),
  1, '(c) the holder claims one due hold'
);
select is(
  (select count(*)::integer from claimed where who = 'racer'),
  1, '(c) the racer, at the same time, gets only the other one'
);
select ok(
  not exists (
    select 1 from claimed h join claimed r on r.booking_id = h.booking_id
    where h.who = 'holder' and r.who = 'racer'
  ),
  '(c) the racer never sees the holder''s claimed row'
);
select is(
  pg_temp.remote_text($$select count(*)::text from public.booking
    where id::text like '00000000-0000-0000-000b-0000000ca0c%' and status = 'hold'$$),
  '2',
  '(c) the claims change no row'
);

select extensions.dblink_disconnect('racer');
select extensions.dblink_disconnect('holder');
select extensions.dblink_exec(
  'setup',
  $$delete from public.stripe_event where event_id like 'evt_bkexprace_%';
  delete from public.tenant where id = '00000000-0000-0000-0000-0000000000ca';
  delete from auth.users where id in ('00000000-0000-0000-0000-0000000ca001',
    '00000000-0000-0000-0000-0000000ca002')$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
