-- public.claim_outbox under a real overlap (issue #62, D6): while one session holds an open claim
-- transaction, a second session's claim skips the held rows, so the two claimed sets are disjoint.
--
-- LANDMINE: a second session cannot see this test transaction's uncommitted rows, so the fixture is
-- committed through a dblink session ('setup') and deleted at the end (and at the start, in case a
-- previous run aborted). dblink as a non-superuser needs a password connection, and the
-- 127.0.0.1 trust rule is refused, so it connects to the db container by its network alias, from
-- DBLINK_HOST and DBLINK_PASSWORD. When they are unset it defaults to supabase_db_host-issebya
-- (from project_id in supabase/config.toml) and the local-only default password postgres of the
-- Supabase CLI database. Local Docker only; no real data.
--
-- The fixture rows are due only in 2999 and every claim is scoped to the fixture tenant at that
-- virtual clock, so a running local worker can neither take the committed rows nor be the source of
-- any claimed row.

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
select plan(5);

select extensions.dblink_connect('setup', :'dblink_conn');
select extensions.dblink_exec(
  'setup', $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c2'$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (id, name)
    values ('00000000-0000-0000-0000-0000000000c2', 'Concurrent claim test')$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into public.outbox (id, tenant_id, kind, dedupe_key, send_after)
    select ('00000000-0000-0000-000e-00000000000' || n)::uuid,
      '00000000-0000-0000-0000-0000000000c2', 'host_new_question',
      'concurrent-claim-test-' || n, '2999-01-01'::timestamptz + n * interval '1 second'
    from generate_series(1, 6) as n$$
);

create temp table fixture_ids on commit drop as
  select ('00000000-0000-0000-000e-00000000000' || n)::uuid as id
  from generate_series(1, 6) as n;

-- The holder claims the 3 oldest rows and keeps its transaction open, so they stay locked.
select extensions.dblink_connect('holder', :'dblink_conn');
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec('holder', 'set local role service_role');
create temp table held on commit drop as
  select id from extensions.dblink(
    'holder',
    $$select id from public.claim_outbox(3, '00000000-0000-0000-0000-0000000000c2', '2999-06-01')$$
  ) as t (id uuid);

-- The second claim runs in its own dblink session too: claimed in this test transaction, the rows
-- would stay locked until the final rollback and block the setup session's teardown delete.
select extensions.dblink_connect('claimer', :'dblink_conn');
select extensions.dblink_exec('claimer', 'begin');
select extensions.dblink_exec('claimer', 'set local role service_role');
create temp table mine on commit drop as
  select id from extensions.dblink(
    'claimer',
    $$select id from public.claim_outbox(100, '00000000-0000-0000-0000-0000000000c2', '2999-06-01')$$
  ) as t (id uuid);

select set_eq(
  'select id from held',
  array[
    '00000000-0000-0000-000e-000000000001'::uuid, '00000000-0000-0000-000e-000000000002'::uuid,
    '00000000-0000-0000-000e-000000000003'::uuid
  ],
  'the holder claimed the 3 oldest fixture rows'
);
select set_eq(
  'select id from mine',
  array[
    '00000000-0000-0000-000e-000000000004'::uuid, '00000000-0000-0000-000e-000000000005'::uuid,
    '00000000-0000-0000-000e-000000000006'::uuid
  ],
  'the overlapping claim got the other 3 fixture rows'
);
select is_empty(
  'select id from held intersect select id from mine',
  'the two claimed sets are disjoint'
);
select set_eq(
  'select id from held union select id from mine',
  'select id from fixture_ids',
  'together the two claims cover every fixture row'
);
select is(
  (select count(*)::int from mine),
  3,
  'the overlapping claim did not wait for and did not return a held row'
);

select extensions.dblink_exec('claimer', 'rollback');
select extensions.dblink_disconnect('claimer');
select extensions.dblink_exec('holder', 'rollback');
select extensions.dblink_disconnect('holder');
select extensions.dblink_exec(
  'setup', $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c2'$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
