-- public.eval_candidate under a real race with a consent revoke (issue #126, D10): a host answer
-- and public.set_eval_consent(tenant, false) on the same tenant serialize on the tenant row, in
-- either order, so after the revoke commits the tenant has no candidates.
--   A. revoke first: the answer waits for the revoke to commit, then sees consent off.
--   B. answer first: the revoke waits for the answer to commit, then deletes its candidate.
--   C. an insert referencing the tenant (FOR KEY SHARE) does not wait for an open revoke (issue
--      #146): the revoke locks the tenant row FOR NO KEY UPDATE, not FOR UPDATE.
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
select plan(10);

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

-- True once the dblink connection has its result; false after about 10 s.
create function pg_temp.finished(conn text) returns boolean
language plpgsql
as $$
begin
  for i in 1..200 loop
    if extensions.dblink_is_busy(conn) = 0 then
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
  $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c7';
  delete from auth.users where id = '00000000-0000-0000-0000-0000000000c7'$$
);
select extensions.dblink_exec(
  'setup',
  $$insert into auth.users (
    id, email, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  ) values (
    '00000000-0000-0000-0000-0000000000c7', 'eval-consent-race@test.local', 'authenticated',
    'authenticated', '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  );
  insert into public.tenant (id, name, plan, eval_consent) values
    ('00000000-0000-0000-0000-0000000000c7', 'Eval consent race test', 'pro', true);
  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-0000000000c7', '00000000-0000-0000-0000-0000000000c7',
      'Eval consent race property', 'Europe/Lisbon');
  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
  ) values
    ('00000000-0000-0000-0002-0000000000c7', '00000000-0000-0000-0000-0000000000c7',
      '00000000-0000-0000-0001-0000000000c7', 'room', 'Eval consent race unit', 2, 10000, 'EUR');
  insert into public.guest (id, user_id, name) values
    ('00000000-0000-0000-0003-0000000000c7', '00000000-0000-0000-0000-0000000000c7', 'Racer');
  insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id) values
    ('00000000-0000-0000-0004-0000000000c7', '00000000-0000-0000-0000-0000000000c7',
      '00000000-0000-0000-0003-0000000000c7', '00000000-0000-0000-0001-0000000000c7',
      '00000000-0000-0000-0002-0000000000c7');
  insert into public.message (
    id, tenant_id, conversation_id, role, content, client_message_id, reply_to_message_id
  ) values
    ('00000000-0000-0000-0005-0000000000c1', '00000000-0000-0000-0000-0000000000c7',
      '00000000-0000-0000-0004-0000000000c7', 'guest', 'Is there a crib?',
      '00000000-0000-0000-0007-0000000000c1', null),
    ('00000000-0000-0000-0005-0000000000c2', '00000000-0000-0000-0000-0000000000c7',
      '00000000-0000-0000-0004-0000000000c7', 'guest', 'Is there a sauna?',
      '00000000-0000-0000-0007-0000000000c2', null),
    ('00000000-0000-0000-0005-0000000000d1', '00000000-0000-0000-0000-0000000000c7',
      '00000000-0000-0000-0004-0000000000c7', 'host', 'Yes, there is a crib.', null,
      '00000000-0000-0000-0005-0000000000c1'),
    ('00000000-0000-0000-0005-0000000000d2', '00000000-0000-0000-0000-0000000000c7',
      '00000000-0000-0000-0004-0000000000c7', 'host', 'No sauna, sorry.', null,
      '00000000-0000-0000-0005-0000000000c2');
  insert into public.unanswered_question (id, tenant_id, conversation_id, message_id, question)
  values
    ('00000000-0000-0000-0008-0000000000c1', '00000000-0000-0000-0000-0000000000c7',
      '00000000-0000-0000-0004-0000000000c7', '00000000-0000-0000-0005-0000000000c1',
      'Is there a crib?'),
    ('00000000-0000-0000-0008-0000000000c2', '00000000-0000-0000-0000-0000000000c7',
      '00000000-0000-0000-0004-0000000000c7', '00000000-0000-0000-0005-0000000000c2',
      'Is there a sauna?')$$
);

select extensions.dblink_connect('holder', :'dblink_conn');
select extensions.dblink_connect('racer', :'dblink_conn');
create temp table racer_pid on commit drop as
  select pid from extensions.dblink('racer', 'select pg_backend_pid()') as t (pid int);

create temp table outcome (step text primary key, result text) on commit drop;

-- A. Revoke first ------------------------------------------------------------------------------
select extensions.dblink_exec('holder', 'begin');
select * from extensions.dblink(
  'holder',
  $$select deleted_candidates
    from public.set_eval_consent('00000000-0000-0000-0000-0000000000c7', false)$$
) as t (deleted_candidates integer);

select extensions.dblink_send_query(
  'racer',
  $$with answered as (
    update public.unanswered_question set status = 'answered'
    where id = '00000000-0000-0000-0008-0000000000c1'
    returning id
  ) select count(*)::text from answered$$
);
insert into outcome values ('a_waited', pg_temp.waited_for_lock((select pid from racer_pid)));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'a_racer', result from extensions.dblink_get_result('racer') as t (result text);
-- dblink_get_result needs one more call to clear the connection for the next query.
select * from extensions.dblink_get_result('racer') as t (result text);

select is(
  (select result from outcome where step = 'a_waited'),
  'true',
  'revoke first: the answer waits on the tenant row the revoke holds'
);
select is(
  (select result from outcome where step = 'a_racer'),
  '1',
  'revoke first: the answer still commits'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select count(*)::integer from public.eval_candidate
     where tenant_id = ''00000000-0000-0000-0000-0000000000c7'''
  ) as t (n integer)$$,
  $$values (0)$$,
  'revoke first: no candidate survives the revoke'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select eval_consent from public.tenant where id = ''00000000-0000-0000-0000-0000000000c7'''
  ) as t (eval_consent boolean)$$,
  $$values (false)$$,
  'revoke first: consent is off'
);

-- Consent on again; the tenant has no candidates, so the plain update deletes nothing.
select extensions.dblink_exec(
  'setup',
  $$update public.tenant set eval_consent = true
    where id = '00000000-0000-0000-0000-0000000000c7'$$
);

-- B. Answer first ------------------------------------------------------------------------------
select extensions.dblink_exec('holder', 'begin');
select extensions.dblink_exec(
  'holder',
  $$update public.unanswered_question set status = 'answered'
    where id = '00000000-0000-0000-0008-0000000000c2'$$
);

select extensions.dblink_send_query(
  'racer',
  $$select deleted_candidates::text
    from public.set_eval_consent('00000000-0000-0000-0000-0000000000c7', false)$$
);
insert into outcome values ('b_waited', pg_temp.waited_for_lock((select pid from racer_pid)));
select extensions.dblink_exec('holder', 'commit');
insert into outcome
  select 'b_racer', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);

select is(
  (select result from outcome where step = 'b_waited'),
  'true',
  'answer first: the revoke waits on the tenant row the answer holds'
);
select is(
  (select result from outcome where step = 'b_racer'),
  '1',
  'answer first: the revoke reports the answer''s candidate as deleted'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select count(*)::integer from public.eval_candidate
     where tenant_id = ''00000000-0000-0000-0000-0000000000c7'''
  ) as t (n integer)$$,
  $$values (0)$$,
  'answer first: no candidate survives the revoke'
);
select results_eq(
  $$select * from extensions.dblink(
    'setup',
    'select status from public.unanswered_question
     where id = ''00000000-0000-0000-0008-0000000000c2'''
  ) as t (status text)$$,
  $$values ('answered'::text)$$,
  'answer first: the answer committed'
);

-- Consent on again, so the revoke below has something to turn off.
select extensions.dblink_exec(
  'setup',
  $$update public.tenant set eval_consent = true
    where id = '00000000-0000-0000-0000-0000000000c7'$$
);

-- C. An insert referencing the tenant does not wait for a revoke --------------------------------
select extensions.dblink_exec('holder', 'begin');
select * from extensions.dblink(
  'holder',
  $$select deleted_candidates
    from public.set_eval_consent('00000000-0000-0000-0000-0000000000c7', false)$$
) as t (deleted_candidates integer);

select extensions.dblink_send_query(
  'racer',
  $$insert into public.llm_call (
    tenant_id, run_id, purpose, model, status, started_at, finished_at
  ) values (
    '00000000-0000-0000-0000-0000000000c7', 'eval-consent-race', 'eval_judge', 'judge-model',
    'ok', now(), now()
  ) returning '1'$$
);
insert into outcome values ('c_finished', pg_temp.finished('racer'));
insert into outcome
  select 'c_racer', result from extensions.dblink_get_result('racer') as t (result text);
select * from extensions.dblink_get_result('racer') as t (result text);
select extensions.dblink_exec('holder', 'commit');

select is(
  (select result from outcome where step = 'c_finished'),
  'true',
  'an insert referencing the tenant does not wait for a revoke'
);
select is(
  (select result from outcome where step = 'c_racer'),
  '1',
  'the insert referencing the tenant commits'
);

select extensions.dblink_disconnect('racer');
select extensions.dblink_disconnect('holder');
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id = '00000000-0000-0000-0000-0000000000c7';
  delete from auth.users where id = '00000000-0000-0000-0000-0000000000c7'$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
