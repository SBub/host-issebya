-- public.apply_stripe_account_state under a real overlap (issue #161, D2, D4, D5).
-- A: the link job (API read, no event id) links the account and keeps its transaction open; a
--    signed account.updated for the same account and hint waits for that tenant row, then finds
--    the new link (never unknown_account, which would lose the event: a redelivery is a duplicate).
-- B: the reverse order: the event links first, the link job waits and finds the link.
--
-- LANDMINE: the dblink setup (committed fixture through a 'setup' session, password connection to
-- the db container alias) is the one of stripe_event_concurrent.test.sql; read its header first.

\getenv dblink_host DBLINK_HOST
\getenv dblink_port DBLINK_PORT
\getenv dblink_password DBLINK_PASSWORD
\if :{?dblink_host} \else \set dblink_host supabase_db_host-issebya \endif
\if :{?dblink_port} \else \set dblink_port 5432 \endif
\if :{?dblink_password} \else \set dblink_password postgres \endif
\set dblink_conn 'host=' :dblink_host ' port=' :dblink_port ' dbname=postgres user=postgres password=' :dblink_password

begin;
create extension if not exists dblink with schema extensions;
select plan(8);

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
  'setup', $$delete from public.stripe_event where event_id like 'evt_cc_%'$$
);
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id in (
    '00000000-0000-0000-0000-0000000000ca', '00000000-0000-0000-0000-0000000000cb'
  )$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (id, name) values
    ('00000000-0000-0000-0000-0000000000ca', 'Connect link job first race test'),
    ('00000000-0000-0000-0000-0000000000cb', 'Connect event first race test')$$
);

select extensions.dblink_connect('holder', :'dblink_conn');
select extensions.dblink_connect('racer', :'dblink_conn');
select extensions.dblink_exec('racer', 'set role service_role');
create temp table racer_pid on commit drop as
  select pid from extensions.dblink('racer', 'select pg_backend_pid()') as t (pid int);

create temp table outcome (step text primary key, result text) on commit drop;

-- A. Link job first, event second ----------------------------------------------------------------

select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
insert into outcome
  select 'a holder', result from extensions.dblink(
    'holder',
    $$select public.apply_stripe_account_state(
      null, '2026-12-01 10:00:00+00', 'acct_cc_a', '00000000-0000-0000-0000-0000000000ca',
      false, false, true, null
    )$$
  ) as t (result text);

select extensions.dblink_send_query(
  'racer',
  $$select public.apply_stripe_account_state(
    'evt_cc_a', '2026-12-01 10:00:01+00', 'acct_cc_a', '00000000-0000-0000-0000-0000000000ca',
    true, true, true, null
  )$$
);
select pg_temp.wait_for_lock((select pid from racer_pid));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'a racer', result from extensions.dblink_get_result('racer') as t (result text);
-- dblink_get_result needs one more call to clear the connection for the next query.
select * from extensions.dblink_get_result('racer') as t (result text);

select is((select result from outcome where step = 'a holder'), 'applied', 'A: the link job links the account');
select ok(
  (select result from outcome where step = 'a racer') in ('applied', 'stale'),
  'A: an event blocked behind the link finds it (never unknown_account)'
);
select is(
  (select n from extensions.dblink(
    'setup',
    $$select count(*)::int from public.tenant where stripe_account_id = 'acct_cc_a'
      and id = '00000000-0000-0000-0000-0000000000ca'$$
  ) as t (n int)),
  1,
  'A: the tenant is linked to the account exactly once'
);
select isnt(
  (select outcome from extensions.dblink(
    'setup', $$select outcome from public.stripe_event where event_id = 'evt_cc_a'$$
  ) as t (outcome text)),
  'unknown_account',
  'A: the event is not recorded as unknown_account'
);

-- B. Event first, link job second ----------------------------------------------------------------

select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
insert into outcome
  select 'b holder', result from extensions.dblink(
    'holder',
    $$select public.apply_stripe_account_state(
      'evt_cc_b', '2026-12-01 10:00:00+00', 'acct_cc_b', '00000000-0000-0000-0000-0000000000cb',
      false, false, true, null
    )$$
  ) as t (result text);

select extensions.dblink_send_query(
  'racer',
  $$select public.apply_stripe_account_state(
    null, '2026-12-01 10:00:01+00', 'acct_cc_b', '00000000-0000-0000-0000-0000000000cb',
    true, true, true, null
  )$$
);
select pg_temp.wait_for_lock((select pid from racer_pid));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'b racer', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select is((select result from outcome where step = 'b holder'), 'applied', 'B: the event links the account');
select ok(
  (select result from outcome where step = 'b racer') in ('applied', 'stale'),
  'B: the link job blocked behind the event finds the link (never unknown_account)'
);
select is(
  (select n from extensions.dblink(
    'setup',
    $$select count(*)::int from public.tenant where stripe_account_id = 'acct_cc_b'
      and id = '00000000-0000-0000-0000-0000000000cb'$$
  ) as t (n int)),
  1,
  'B: the tenant is linked to the account exactly once'
);
select is(
  (select outcome from extensions.dblink(
    'setup', $$select outcome from public.stripe_event where event_id = 'evt_cc_b'$$
  ) as t (outcome text)),
  'applied',
  'B: the event is recorded as applied'
);

select extensions.dblink_disconnect('racer');
select extensions.dblink_disconnect('holder');
select extensions.dblink_exec(
  'setup', $$delete from public.stripe_event where event_id like 'evt_cc_%'$$
);
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id in (
    '00000000-0000-0000-0000-0000000000ca', '00000000-0000-0000-0000-0000000000cb'
  )$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
