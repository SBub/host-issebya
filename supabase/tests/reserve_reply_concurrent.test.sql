-- public.reserve_reply under a real overlap (issue #59, D8): while one session holds an open
-- reservation, a second session's reservation of the same tenant waits on the quota row lock and
-- then sees the first one's count, so two reservations at limit - 1 never both succeed and two
-- crossings of 80 percent queue one warning.
--
-- Same dblink setup as outbox_claim_concurrent.test.sql (see its LANDMINE): the fixture is
-- committed through the 'setup' session with its own fixed ids and deleted at the start and the
-- end. A running local outbox worker may claim the queued warning; the assertions count rows by
-- dedupe_key, not by status.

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
select plan(13);

select extensions.dblink_connect('setup', :'dblink_conn');
select extensions.dblink_exec(
  'setup', $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c3'$$
);
select extensions.dblink_exec(
  'setup', $$delete from auth.users where id = '00000000-0000-0000-0000-0000000000c4'$$
);
select * from extensions.dblink(
  'setup',
  $$select tests.create_user(
    '00000000-0000-0000-0000-0000000000c4', 'reserve-concurrent-guest@test.local'
  )::text$$
) as t (r text);
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (id, name, plan)
    values ('00000000-0000-0000-0000-0000000000c3', 'Concurrent reserve test', 'pro')$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.property (id, tenant_id, name, timezone)
    values ('00000000-0000-0000-0001-0000000000c3', '00000000-0000-0000-0000-0000000000c3',
      'Concurrent property', 'Europe/Lisbon')$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.property_unit (
      id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency,
      ical_export_token
    ) values ('00000000-0000-0000-0002-0000000000c3', '00000000-0000-0000-0000-0000000000c3',
      '00000000-0000-0000-0001-0000000000c3', 'apartment', 'Concurrent unit', 2, 10000, 'EUR',
      'token-unit-reserve-concurrent')$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.guest (id, user_id, name)
    values ('00000000-0000-0000-0003-0000000000c3', '00000000-0000-0000-0000-0000000000c4',
      'Concurrent guest')$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id)
    values ('00000000-0000-0000-0004-0000000000c3', '00000000-0000-0000-0000-0000000000c3',
      '00000000-0000-0000-0003-0000000000c3', '00000000-0000-0000-0001-0000000000c3',
      '00000000-0000-0000-0002-0000000000c3')$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
    select ('00000000-0000-0000-0005-0000000003c' || n)::uuid,
      '00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0004-0000000000c3', 'guest',
      'Question ' || n, ('00000000-0000-0000-0007-0000000003c' || n)::uuid
    from generate_series(1, 4) as n$$
);
-- included 2: the limit is 2 + ceil(0.2) = 3, so used 2 is limit - 1.
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant_quota (tenant_id, period_start, included, overage_percent, used, warned_at)
    values ('00000000-0000-0000-0000-0000000000c3', private.current_period_start(), 2, 10, 2, now())$$
);

select extensions.dblink_connect('holder', :'dblink_conn');
select extensions.dblink_connect('claimer', :'dblink_conn');

-- Case 1: two reservations at limit - 1 -----------------------------------------------------------

select extensions.dblink_exec('holder', 'begin');
select * from extensions.dblink(
  'holder',
  $$select tests.authenticate_as_agent(
    '00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0004-0000000000c3'
  )::text$$
) as t (r text);
create temp table held on commit drop as
  select r::jsonb as result from extensions.dblink(
    'holder', $$select public.reserve_reply('00000000-0000-0000-0005-0000000003c1')::text$$
  ) as t (r text);

select extensions.dblink_exec('claimer', 'begin');
select * from extensions.dblink(
  'claimer',
  $$select tests.authenticate_as_agent(
    '00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0004-0000000000c3'
  )::text$$
) as t (r text);
select extensions.dblink_send_query(
  'claimer', $$select public.reserve_reply('00000000-0000-0000-0005-0000000003c2')::text$$
);
select pg_sleep(0.5);
select is(
  extensions.dblink_is_busy('claimer'),
  1,
  'the second reservation waits on the quota row lock of the first'
);

select extensions.dblink_exec('holder', 'commit');
create temp table waited on commit drop as
  select r::jsonb as result from extensions.dblink_get_result('claimer') as t (r text);
select * from extensions.dblink_get_result('claimer') as t (r text);
select extensions.dblink_exec('claimer', 'commit');

select is(
  (select result from held),
  '{"status": "reserved", "used": 3, "included": 2}'::jsonb,
  'the first reservation takes the last reply'
);
select is(
  (select result from waited),
  '{"status": "limit_reached", "used": 3, "included": 2}'::jsonb,
  'the waiting reservation sees the new count and is refused'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-0000000000c3'),
  3,
  'the counter never passes the limit'
);
select is(
  (select status from public.usage_event where message_id = '00000000-0000-0000-0005-0000000003c1'),
  'reserved',
  'the first message is reserved'
);
select is(
  (select status from public.usage_event where message_id = '00000000-0000-0000-0005-0000000003c2'),
  'released',
  'the refused message is released'
);

-- Case 2: two reservations crossing 80 percent ---------------------------------------------------

select extensions.dblink_exec(
  'setup',
  $$update public.tenant_quota set included = 10, used = 7, warned_at = null
    where tenant_id = '00000000-0000-0000-0000-0000000000c3'$$
);
select extensions.dblink_exec(
  'setup',
  $$delete from public.outbox where tenant_id = '00000000-0000-0000-0000-0000000000c3'$$
);

select extensions.dblink_exec('holder', 'begin');
select * from extensions.dblink(
  'holder',
  $$select tests.authenticate_as_agent(
    '00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0004-0000000000c3'
  )::text$$
) as t (r text);
create temp table held_80 on commit drop as
  select r::jsonb as result from extensions.dblink(
    'holder', $$select public.reserve_reply('00000000-0000-0000-0005-0000000003c3')::text$$
  ) as t (r text);

select extensions.dblink_exec('claimer', 'begin');
select * from extensions.dblink(
  'claimer',
  $$select tests.authenticate_as_agent(
    '00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0004-0000000000c3'
  )::text$$
) as t (r text);
select extensions.dblink_send_query(
  'claimer', $$select public.reserve_reply('00000000-0000-0000-0005-0000000003c4')::text$$
);
select pg_sleep(0.5);
select is(
  extensions.dblink_is_busy('claimer'),
  1,
  'the second crossing waits on the quota row lock of the first'
);

select extensions.dblink_exec('holder', 'commit');
create temp table waited_80 on commit drop as
  select r::jsonb as result from extensions.dblink_get_result('claimer') as t (r text);
select * from extensions.dblink_get_result('claimer') as t (r text);
select extensions.dblink_exec('claimer', 'commit');

select is((select result ->> 'used' from held_80), '8', 'the first crossing counts the eighth');
select is((select result ->> 'used' from waited_80), '9', 'the waiting one counts the ninth');
select is(
  (select count(*)::int from public.outbox
    where dedupe_key = 'quota-80-00000000-0000-0000-0000-0000000000c3-'
      || private.current_period_start()),
  1,
  'exactly one 80 percent warning is queued'
);
select is(
  (select count(*)::int from public.outbox where tenant_id = '00000000-0000-0000-0000-0000000000c3'),
  1,
  'no other outbox row for the tenant'
);
select isnt(
  (select warned_at from public.tenant_quota
    where tenant_id = '00000000-0000-0000-0000-0000000000c3'),
  null,
  'warned_at is set'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-0000000000c3'),
  9,
  'both crossings were counted once'
);

select extensions.dblink_disconnect('claimer');
select extensions.dblink_disconnect('holder');
select extensions.dblink_exec(
  'setup', $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c3'$$
);
select extensions.dblink_exec(
  'setup', $$delete from auth.users where id = '00000000-0000-0000-0000-0000000000c4'$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
