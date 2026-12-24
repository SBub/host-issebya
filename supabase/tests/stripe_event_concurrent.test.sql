-- public.apply_stripe_event under a real overlap (issue #85, D2, D4).
-- A: a second event for a customer that a concurrent call is linking right now waits for that
--    tenant row, then finds the new link and applies (before the fix it returned unknown_customer
--    and the event was lost, since a redelivery is a duplicate).
-- B: two concurrent calls with the same event id: the second waits for the first and is a
--    duplicate, with one stripe_event row (documents current behaviour).
--
-- LANDMINE: a second session cannot see this test transaction's uncommitted rows, so the fixture is
-- committed through a dblink session ('setup') and deleted at the end (and at the start, in case a
-- previous run aborted). dblink as a non-superuser needs a password connection, and the
-- 127.0.0.1 trust rule is refused, so it connects to the db container by its network alias, from
-- DBLINK_HOST and DBLINK_PASSWORD. When they are unset it defaults to supabase_db_host-issebya
-- (from project_id in supabase/config.toml) and the local-only default password postgres of the
-- Supabase CLI database. Local Docker only; no real data.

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
  'setup',
  $$delete from public.stripe_event where event_id like 'evt_race_%' or event_id like 'evt_dup_%'$$
);
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id in (
    '00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000c4'
  )$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (id, name) values
    ('00000000-0000-0000-0000-0000000000c3', 'Stripe first link race test'),
    ('00000000-0000-0000-0000-0000000000c4', 'Stripe duplicate event race test')$$
);

select extensions.dblink_connect('holder', :'dblink_conn');
select extensions.dblink_connect('racer', :'dblink_conn');
select extensions.dblink_exec('racer', 'set role service_role');
create temp table racer_pid on commit drop as
  select pid from extensions.dblink('racer', 'select pg_backend_pid()') as t (pid int);

create temp table outcome (step text primary key, result text) on commit drop;

-- A. First link race -------------------------------------------------------------------------------

-- The holder links cus_race to c3 and keeps its transaction open, so it holds the tenant row.
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
insert into outcome
  select 'race holder', result from extensions.dblink(
    'holder',
    $$select public.apply_stripe_event(
      'evt_race_1', 'checkout.session.completed', '2026-12-01 10:00:00+00', 'cus_race', null,
      null, null, false, '00000000-0000-0000-0000-0000000000c3'
    )$$
  ) as t (result text);

select extensions.dblink_send_query(
  'racer',
  $$select public.apply_stripe_event(
    'evt_race_2', 'customer.subscription.created', '2026-12-01 10:00:00+00', 'cus_race',
    'sub_race', 'active', null, false, '00000000-0000-0000-0000-0000000000c3'
  )$$
);
select pg_temp.wait_for_lock((select pid from racer_pid));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'race racer', result from extensions.dblink_get_result('racer') as t (result text);
-- dblink_get_result needs one more call to clear the connection for the next query.
select * from extensions.dblink_get_result('racer') as t (result text);

select is(
  (select result from outcome where step = 'race holder'),
  'ignored',
  'the first event links the customer (no subscription yet)'
);
select is(
  (select result from outcome where step = 'race racer'),
  'applied',
  'an event blocked behind a concurrent first link finds that link and applies'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select t.stripe_customer_id, t.plan, s.stripe_subscription_id
     from public.tenant t join public.tenant_subscription s on s.tenant_id = t.id
     where t.id = ''00000000-0000-0000-0000-0000000000c3'''
  ) as t (customer text, plan text, subscription text)$$,
  $$values ('cus_race'::text, 'pro'::text, 'sub_race'::text)$$,
  'the tenant is linked, on pro and holds the subscription'
);
select is(
  (select outcome from extensions.dblink(
    'setup', $$select outcome from public.stripe_event where event_id = 'evt_race_2'$$
  ) as t (outcome text)),
  'applied',
  'the second event is recorded as applied, not lost'
);

-- B. Concurrent duplicate event id -----------------------------------------------------------------

-- The holder applies evt_dup_1 and keeps its uncommitted stripe_event row open.
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
insert into outcome
  select 'dup holder', result from extensions.dblink(
    'holder',
    $$select public.apply_stripe_event(
      'evt_dup_1', 'checkout.session.completed', '2026-12-01 10:00:00+00', 'cus_dup', 'sub_dup',
      'active', null, false, '00000000-0000-0000-0000-0000000000c4'
    )$$
  ) as t (result text);

select extensions.dblink_send_query(
  'racer',
  $$select public.apply_stripe_event(
    'evt_dup_1', 'checkout.session.completed', '2026-12-01 10:00:00+00', 'cus_dup', 'sub_dup',
    'active', null, false, '00000000-0000-0000-0000-0000000000c4'
  )$$
);
select pg_temp.wait_for_lock((select pid from racer_pid));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'dup racer', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select is((select result from outcome where step = 'dup holder'), 'applied', 'the first call applies');
select is(
  (select result from outcome where step = 'dup racer'),
  'duplicate',
  'a concurrent call with the same event id waits and is a duplicate'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup', 'select outcome from public.stripe_event where event_id = ''evt_dup_1'''
  ) as t (outcome text)$$,
  $$values ('applied'::text)$$,
  'the event is recorded once, as applied'
);
select is(
  (select plan from extensions.dblink(
    'setup',
    $$select plan from public.tenant where id = '00000000-0000-0000-0000-0000000000c4'$$
  ) as t (plan text)),
  'pro',
  'the event applied once gives pro'
);

select extensions.dblink_disconnect('racer');
select extensions.dblink_disconnect('holder');
select extensions.dblink_exec(
  'setup',
  $$delete from public.stripe_event where event_id like 'evt_race_%' or event_id like 'evt_dup_%'$$
);
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id in (
    '00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000c4'
  )$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
