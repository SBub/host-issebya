-- Host messages under a real overlap (issue #299, D3): two messages at 19 of 20 never both pass, a
-- double send of one client id gives one message, and an answer and a guest message at the same
-- moment do not deadlock, whichever comes first.
--
-- Same dblink setup as guest_messages_concurrent.test.sql: the fixture is committed through the
-- 'setup' session with its own fixed ids and deleted at the start and the end.

\getenv dblink_host DBLINK_HOST
\getenv dblink_port DBLINK_PORT
\getenv dblink_password DBLINK_PASSWORD
\if :{?dblink_host} \else \set dblink_host supabase_db_host-issebya \endif
\if :{?dblink_port} \else \set dblink_port 5432 \endif
\if :{?dblink_password} \else \set dblink_password postgres \endif
\set dblink_conn 'host=' :dblink_host ' port=' :dblink_port ' dbname=postgres user=postgres password=' :dblink_password

begin;
create extension if not exists dblink with schema extensions;
select plan(18);

-- True once the backend pid waits on a lock; false after about 10 s.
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
select extensions.dblink_exec('setup', $$
  delete from public.tenant where id = '00000000-0000-0000-0000-000000029900';
  delete from auth.users where id in (
    '00000000-0000-0000-0000-000000029901', '00000000-0000-0000-0000-000000029902'
  );
$$);
select * from extensions.dblink('setup', $$select tests.create_user(
  '00000000-0000-0000-0000-000000029901', 'host-messages-race-host@test.local')::text$$) as t (r text);
select * from extensions.dblink('setup', $$select tests.create_user(
  '00000000-0000-0000-0000-000000029902', 'host-messages-race-guest@test.local')::text$$) as t (r text);
-- On Free, so a guest message locks the conversation and then the open question.
select extensions.dblink_exec('setup', $$
  insert into public.tenant (id, name) values
    ('00000000-0000-0000-0000-000000029900', 'Host message race test');
  insert into public.tenant_member (tenant_id, user_id, role) values
    ('00000000-0000-0000-0000-000000029900', '00000000-0000-0000-0000-000000029901', 'owner');
  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-000000029900', '00000000-0000-0000-0000-000000029900',
      'Race property', 'Europe/Lisbon');
  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency, chat_enabled
  ) values
    ('00000000-0000-0000-0002-000000029900', '00000000-0000-0000-0000-000000029900',
      '00000000-0000-0000-0001-000000029900', 'room', 'Race unit', 2, 10000, 'EUR', true);
  insert into public.guest (id, user_id, name) values
    ('00000000-0000-0000-0003-000000029902', '00000000-0000-0000-0000-000000029902', 'Racer');
  insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id) values
    ('00000000-0000-0000-0004-000000029900', '00000000-0000-0000-0000-000000029900',
      '00000000-0000-0000-0003-000000029902', '00000000-0000-0000-0001-000000029900',
      '00000000-0000-0000-0002-000000029900');
  insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
  select '00000000-0000-0000-0000-000000029900', '00000000-0000-0000-0004-000000029900', 'host',
    'Filler', gen_random_uuid()
  from generate_series(1, 19);
$$);

-- 'one' and 'two' are the host, 'guest' the guest.
select extensions.dblink_connect('one', :'dblink_conn');
select extensions.dblink_connect('two', :'dblink_conn');
select extensions.dblink_connect('guest', :'dblink_conn');
create temp table pids on commit drop as
  select 'one' as name, pid from extensions.dblink('one', 'select pg_backend_pid()') as t (pid int)
  union all
  select 'two', pid from extensions.dblink('two', 'select pg_backend_pid()') as t (pid int)
  union all
  select 'guest', pid from extensions.dblink('guest', 'select pg_backend_pid()') as t (pid int);

-- The session acts as p_user for good; try() returns the statement's text or the SQLSTATE.
create function pg_temp.prepare(conn text, p_user uuid) returns void
language plpgsql
as $$
begin
  perform extensions.dblink_exec(conn, format($q$
    create function pg_temp.try(p_sql text) returns text language plpgsql as $f$
    declare
      v_result text;
    begin
      execute p_sql into v_result;
      return v_result;
    exception when others then
      return sqlstate;
    end;
    $f$;
    set request.jwt.claims = %L;
    set role authenticated;
  $q$, json_build_object('sub', p_user, 'role', 'authenticated')::text));
end;
$$;
select pg_temp.prepare('one', '00000000-0000-0000-0000-000000029901');
select pg_temp.prepare('two', '00000000-0000-0000-0000-000000029901');
select pg_temp.prepare('guest', '00000000-0000-0000-0000-000000029902');

create function pg_temp.host_sql(p_client_id uuid default gen_random_uuid()) returns text
language sql
as $$
  select format('select pg_temp.try(%L)', format(
    'select (public.send_host_message(%L, %L, %L)).id',
    '00000000-0000-0000-0004-000000029900', p_client_id, 'Racing'
  ))
$$;
create function pg_temp.guest_sql() returns text
language sql
as $$
  select format('select pg_temp.try(%L)', format(
    'select (public.send_guest_message(%L, %L, %L)).role',
    '00000000-0000-0000-0004-000000029900', gen_random_uuid(), 'A question'
  ))
$$;
-- Answers the open question of the conversation.
create function pg_temp.answer_sql() returns text
language sql
as $$
  select format('select pg_temp.try(%L)', format(
    $q$select public.answer_unanswered_question(q.id, 'The answer', %L, false) ->> 'status'
      from public.unanswered_question q
      where q.conversation_id = '00000000-0000-0000-0004-000000029900' and q.status = 'open'$q$,
    gen_random_uuid()
  ))
$$;
-- One blocking call on a connection.
create function pg_temp.call(conn text, p_sql text) returns text
language sql
as $$ select r from extensions.dblink(conn, p_sql) as t (r text) $$;
-- The answer of a call sent with dblink_send_query, waiting for it.
create function pg_temp.answer(conn text) returns text
language plpgsql
as $$
declare
  v_result text;
begin
  select r into v_result from extensions.dblink_get_result(conn) as t (r text);
  perform * from extensions.dblink_get_result(conn) as t (r text);
  return v_result;
end;
$$;

-- Case 1: two host messages at 19 --------------------------------------------------------------------
select extensions.dblink_exec('one', 'begin');
select matches(pg_temp.call('one', pg_temp.host_sql()), '^.{36}$', 'case 1: message 20 is stored');
select extensions.dblink_send_query('two', pg_temp.host_sql());
select ok(
  pg_temp.waited_for_lock((select pid from pids where name = 'two')),
  'case 1: the other message waits on the conversation'
);
select extensions.dblink_exec('one', 'commit');
select is(pg_temp.answer('two'), 'PT429', 'case 1: then it is refused');
select is(
  (select count(*)::int from public.message
    where conversation_id = '00000000-0000-0000-0004-000000029900'),
  20,
  'case 1: 20 messages are stored'
);

-- Case 2: a double send of one client id ---------------------------------------------------------------
select extensions.dblink_exec('setup', $$
  update public.message set created_at = now() - interval '2 hours'
    where conversation_id = '00000000-0000-0000-0004-000000029900'
$$);
create temp table double_send (label text, id text) on commit drop;
select extensions.dblink_exec('one', 'begin');
insert into double_send
  select 'one', pg_temp.call('one', pg_temp.host_sql('00000000-0000-0000-0008-000000029900'));
select extensions.dblink_send_query('two', pg_temp.host_sql('00000000-0000-0000-0008-000000029900'));
select ok(
  pg_temp.waited_for_lock((select pid from pids where name = 'two')),
  'case 2: the second send waits'
);
select extensions.dblink_exec('one', 'commit');
insert into double_send select 'two', pg_temp.answer('two');
select matches(
  (select id from double_send where label = 'one'), '^.{36}$', 'case 2: the first send is stored'
);
select is(
  (select id from double_send where label = 'two'),
  (select id from double_send where label = 'one'),
  'case 2: both return the same message'
);
select is(
  (select count(*)::int from public.message
    where client_message_id = '00000000-0000-0000-0008-000000029900'),
  1,
  'case 2: one message is stored'
);

-- Case 3: the host answers first, then the guest writes --------------------------------------------------
select is(pg_temp.call('guest', pg_temp.guest_sql()), 'guest', 'case 3: a question is open');
select extensions.dblink_exec('one', 'begin');
select is(pg_temp.call('one', pg_temp.answer_sql()), 'answered', 'case 3: the host answers');
select extensions.dblink_send_query('guest', pg_temp.guest_sql());
select ok(
  pg_temp.waited_for_lock((select pid from pids where name = 'guest')),
  'case 3: the guest message waits on the question'
);
select extensions.dblink_exec('one', 'commit');
select is(pg_temp.answer('guest'), 'guest', 'case 3: the guest message is stored, no deadlock');

-- Case 4: the guest writes first, then the host answers --------------------------------------------------
-- The guest message of case 3 opened a new question.
select extensions.dblink_exec('guest', 'begin');
select is(pg_temp.call('guest', pg_temp.guest_sql()), 'guest', 'case 4: the guest writes');
select extensions.dblink_send_query('one', pg_temp.answer_sql());
select ok(
  pg_temp.waited_for_lock((select pid from pids where name = 'one')),
  'case 4: the answer waits on the question'
);
select extensions.dblink_exec('guest', 'commit');
select is(pg_temp.answer('one'), 'answered', 'case 4: the answer is stored, no deadlock');

-- Case 5: the deadlock itself ----------------------------------------------------------------------------
-- The host holds the question, the guest message holds the conversation and waits on the question.
-- The host message of the answer must not wait on the conversation.
select is(pg_temp.call('guest', pg_temp.guest_sql()), 'guest', 'case 5: a question is open');
select extensions.dblink_exec('one', 'begin');
select * from extensions.dblink('one', $$select id::text from public.unanswered_question
  where conversation_id = '00000000-0000-0000-0004-000000029900' and status = 'open'
  for update$$) as t (r text);
select extensions.dblink_send_query('guest', pg_temp.guest_sql());
select pg_temp.waited_for_lock((select pid from pids where name = 'guest'));
select extensions.dblink_exec('one', $$set local lock_timeout = '3s'$$);
select is(
  pg_temp.call('one', pg_temp.answer_sql()), 'answered',
  'case 5: the answer goes through while the guest message holds the conversation'
);
select extensions.dblink_exec('one', 'commit');
select is(pg_temp.answer('guest'), 'guest', 'case 5: then the guest message is stored');

select extensions.dblink_disconnect('one');
select extensions.dblink_disconnect('two');
select extensions.dblink_disconnect('guest');
select extensions.dblink_exec('setup', $$
  delete from public.tenant where id = '00000000-0000-0000-0000-000000029900';
  delete from auth.users where id in (
    '00000000-0000-0000-0000-000000029901', '00000000-0000-0000-0000-000000029902'
  );
$$);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
