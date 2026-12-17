-- The seasonal currency lock under a real race (issue #151, follow-up of #127, D2): a season insert
-- and a unit currency change on the same unit serialize on the unit row, in either order, so a
-- season never ends up in a currency other than its unit's.
--   A. season first: the currency change waits on the uncommitted season's KEY SHARE lock, then
--      price_period_unit_currency_fkey (ON UPDATE RESTRICT) sees the committed season and refuses
--      it with 23503.
--   B. currency first: the season insert waits on the uncommitted currency change, then reads the
--      new currency and commits in it.
-- An application pre-check (count the seasons, then update) or a BEFORE UPDATE trigger on
-- property_unit could not do this: under READ COMMITTED neither sees the other session's
-- uncommitted season.
--
-- LANDMINE: a second session cannot see this test transaction's uncommitted rows, so the fixture is
-- committed through a dblink session ('setup') and deleted at the end (and at the start, in case a
-- previous run aborted). dblink as a non-superuser needs a password connection, and the
-- 127.0.0.1 trust rule is refused, so it connects to the db container by its network alias, from
-- DBLINK_HOST and DBLINK_PASSWORD. When they are unset it defaults to supabase_db_host-issebya
-- (from project_id in supabase/config.toml) and the local-only default password postgres of the
-- Supabase CLI database. Local Docker only; no real data.

-- The dblink connection string, as in price_period_concurrent.test.sql.
\getenv dblink_host DBLINK_HOST
\getenv dblink_port DBLINK_PORT
\getenv dblink_password DBLINK_PASSWORD
\if :{?dblink_host} \else \set dblink_host supabase_db_host-issebya \endif
\if :{?dblink_port} \else \set dblink_port 5432 \endif
\if :{?dblink_password} \else \set dblink_password postgres \endif
\set dblink_conn 'host=' :dblink_host ' port=' :dblink_port ' dbname=postgres user=postgres password=' :dblink_password

begin;
create extension if not exists dblink with schema extensions;
select plan(9);

-- True once the backend pid waits on a lock; false after about 10 s, so a session that never
-- waits fails an assertion instead of hanging.
create function pg_temp.waited_for_lock(target int) returns boolean
language plpgsql
as $$
begin
  for i in 1..200 loop
    perform pg_stat_clear_snapshot();
    if exists (
      select 1 from pg_stat_activity a where a.pid = target and a.wait_event_type = 'Lock'
    ) then
      return true;
    end if;
    perform pg_sleep(0.05);
  end loop;
  return false;
end;
$$;

select extensions.dblink_connect('setup', :'dblink_conn');
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c5'$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (id, name) values
    ('00000000-0000-0000-0000-0000000000c5', 'Seasonal currency race test');
  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-0000000000c5', '00000000-0000-0000-0000-0000000000c5',
      'Seasonal currency race property', 'Europe/Lisbon');
  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
  ) values
    ('00000000-0000-0000-0002-0000000000c5', '00000000-0000-0000-0000-0000000000c5',
      '00000000-0000-0000-0001-0000000000c5', 'room', 'Seasonal currency race unit', 2, 10000,
      'EUR')$$
);

select extensions.dblink_connect('holder', :'dblink_conn');
select extensions.dblink_connect('racer', :'dblink_conn');
create temp table racer_pid on commit drop as
  select pid from extensions.dblink('racer', 'select pg_backend_pid()') as t (pid int);

create temp table outcome (step text primary key, result text) on commit drop;

-- The racer's currency change, as a function of its own session: 'committed', or '23503' when
-- the foreign key refuses it.
select extensions.dblink_exec(
  'racer',
  $q$create function pg_temp.try_currency_change() returns text
  language plpgsql
  as $fn$
  begin
    update public.property_unit set currency = 'USD'
      where id = '00000000-0000-0000-0002-0000000000c5';
    return 'committed';
  exception when foreign_key_violation then
    return '23503';
  end;
  $fn$$q$
);

-- A. Season first ------------------------------------------------------------------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec(
  'holder',
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-0000000000c5', '00000000-0000-0000-0002-0000000000c5',
      'Summer', '2030-07-01', '2030-08-01', 14000)$$
);

select extensions.dblink_send_query('racer', 'select pg_temp.try_currency_change()');
insert into outcome values ('a_waited', pg_temp.waited_for_lock((select pid from racer_pid)));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'a_racer', result from extensions.dblink_get_result('racer') as t (result text);
-- dblink_get_result needs one more call to clear the connection for the next query.
select * from extensions.dblink_get_result('racer') as t (result text);

select is(
  (select result from outcome where step = 'a_waited'),
  'true',
  'season first: the currency change waits on the uncommitted season'
);
select is(
  (select result from outcome where step = 'a_racer'),
  '23503',
  'season first: the currency change is refused by price_period_unit_currency_fkey'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select currency from public.property_unit
     where id = ''00000000-0000-0000-0002-0000000000c5'''
  ) as t (currency text)$$,
  $$values ('EUR'::text)$$,
  'season first: the unit is still in EUR'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select currency from public.price_period
     where property_unit_id = ''00000000-0000-0000-0002-0000000000c5'''
  ) as t (currency text)$$,
  $$values ('EUR'::text)$$,
  'season first: the season is in EUR'
);

-- Reset the fixture: no seasons, the unit in EUR.
select extensions.dblink_exec(
  'setup',
  $$delete from public.price_period
    where property_unit_id = '00000000-0000-0000-0002-0000000000c5';
  update public.property_unit set currency = 'EUR'
    where id = '00000000-0000-0000-0002-0000000000c5'$$
);

-- B. Currency first ----------------------------------------------------------------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec(
  'holder',
  $$update public.property_unit set currency = 'USD'
    where id = '00000000-0000-0000-0002-0000000000c5'$$
);

select extensions.dblink_send_query(
  'racer',
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-0000000000c5', '00000000-0000-0000-0002-0000000000c5',
      'Winter', '2030-12-01', '2031-01-01', 9000)
    returning currency$$
);
insert into outcome values ('b_waited', pg_temp.waited_for_lock((select pid from racer_pid)));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'b_racer', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select is(
  (select result from outcome where step = 'b_waited'),
  'true',
  'currency first: the season insert waits on the uncommitted currency change'
);
select is(
  (select result from outcome where step = 'b_racer'),
  'USD',
  'currency first: the season commits in the new currency'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select currency from public.property_unit
     where id = ''00000000-0000-0000-0002-0000000000c5'''
  ) as t (currency text)$$,
  $$values ('USD'::text)$$,
  'currency first: the unit is in USD'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select currency from public.price_period
     where property_unit_id = ''00000000-0000-0000-0002-0000000000c5'''
  ) as t (currency text)$$,
  $$values ('USD'::text)$$,
  'currency first: the season is in USD'
);

-- No season of the unit ever disagrees with it.
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select count(*)::integer from public.price_period pp
     join public.property_unit pu on pu.tenant_id = pp.tenant_id and pu.id = pp.property_unit_id
     where pu.id = ''00000000-0000-0000-0002-0000000000c5'' and pp.currency <> pu.currency'
  ) as t (n integer)$$,
  $$values (0)$$,
  'no season of the unit has a currency other than the unit''s'
);

select extensions.dblink_disconnect('racer');
select extensions.dblink_disconnect('holder');
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c5'$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
