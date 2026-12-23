-- Guest messages under a real overlap (issue #267, D3): two first messages on Free make one item and
-- one email, two messages at 19 of 20 never both pass, a guest message and the host's answer do not
-- deadlock, two chats opened at 2 of 3 never both pass, and a first chat message does not deadlock
-- with a booking hold.
--
-- Same dblink setup as reserve_reply_concurrent.test.sql: the fixture is committed through the
-- 'setup' session with its own fixed ids and deleted at the start and the end. A running local
-- outbox worker may claim the queued emails; the assertions count rows, not status.

\getenv dblink_host DBLINK_HOST
\getenv dblink_port DBLINK_PORT
\getenv dblink_password DBLINK_PASSWORD
\if :{?dblink_host} \else \set dblink_host supabase_db_host-issebya \endif
\if :{?dblink_port} \else \set dblink_port 5432 \endif
\if :{?dblink_password} \else \set dblink_password postgres \endif
\set dblink_conn 'host=' :dblink_host ' port=' :dblink_port ' dbname=postgres user=postgres password=' :dblink_password

begin;
create extension if not exists dblink with schema extensions;
select plan(20);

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
  delete from public.tenant where id = '00000000-0000-0000-0000-000000026700';
  delete from auth.users where id = '00000000-0000-0000-0000-000000026701';
$$);
select * from extensions.dblink('setup', $$select tests.create_user(
  '00000000-0000-0000-0000-000000026701', 'guest-messages-race@test.local')::text$$) as t (r text);
select extensions.dblink_exec('setup', $$
  insert into public.tenant (id, name) values
    ('00000000-0000-0000-0000-000000026700', 'Guest message race test');
  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-000000026700', '00000000-0000-0000-0000-000000026700',
      'Race property', 'Europe/Lisbon');
  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency, chat_enabled
  )
  select ('00000000-0000-0000-0002-00000002670' || n)::uuid,
    '00000000-0000-0000-0000-000000026700', '00000000-0000-0000-0001-000000026700', 'room',
    'Race unit ' || n, 2, 10000, 'EUR', true
  from generate_series(1, 5) as n;
  insert into public.guest (id, user_id, name) values
    ('00000000-0000-0000-0003-000000026701', '00000000-0000-0000-0000-000000026701', 'Racer');
  insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id) values
    ('00000000-0000-0000-0004-000000026700', '00000000-0000-0000-0000-000000026700',
      '00000000-0000-0000-0003-000000026701', '00000000-0000-0000-0001-000000026700',
      '00000000-0000-0000-0002-000000026701');
$$);

select extensions.dblink_connect('one', :'dblink_conn');
select extensions.dblink_connect('two', :'dblink_conn');
create temp table pids on commit drop as
  select 'one' as name, pid from extensions.dblink('one', 'select pg_backend_pid()') as t (pid int)
  union all
  select 'two', pid from extensions.dblink('two', 'select pg_backend_pid()') as t (pid int);

-- Both sessions act as the guest for good; try() returns 'ok' or the SQLSTATE.
create function pg_temp.prepare(conn text) returns void
language plpgsql
as $$
begin
  perform extensions.dblink_exec(conn, $q$
    create function pg_temp.try(p_sql text) returns text language plpgsql as $f$
    begin
      execute p_sql;
      return 'ok';
    exception when others then
      return sqlstate;
    end;
    $f$;
    set request.jwt.claims =
      '{"sub": "00000000-0000-0000-0000-000000026701", "role": "authenticated"}';
    set role authenticated;
  $q$);
end;
$$;
select pg_temp.prepare('one');
select pg_temp.prepare('two');

create function pg_temp.send_sql() returns text
language sql
as $$
  select $q$select pg_temp.try($t$select public.send_guest_message(
    '00000000-0000-0000-0004-000000026700', gen_random_uuid(), 'Racing')$t$)$q$
$$;
create function pg_temp.open_sql(p_n integer) returns text
language sql
as $$
  select format(
    $q$select pg_temp.try('select public.ensure_conversation(''00000000-0000-0000-0002-00000002670%s'')')$q$,
    p_n
  )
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

-- Case 1: two first messages on Free ---------------------------------------------------------------
select extensions.dblink_exec('one', 'begin');
select is(pg_temp.call('one', pg_temp.send_sql()), 'ok', 'case 1: the first message is stored');
select extensions.dblink_send_query('two', pg_temp.send_sql());
select ok(
  pg_temp.waited_for_lock((select pid from pids where name = 'two')),
  'case 1: the second message waits on the conversation'
);
select extensions.dblink_exec('one', 'commit');
select is(pg_temp.answer('two'), 'ok', 'case 1: then it is stored too');
select is(
  (select count(*)::int from public.unanswered_question
    where tenant_id = '00000000-0000-0000-0000-000000026700'),
  1,
  'case 1: one item'
);
select is(
  (select count(*)::int from public.outbox
    where tenant_id = '00000000-0000-0000-0000-000000026700'),
  1,
  'case 1: one email'
);

-- Case 2: two messages at 19 -------------------------------------------------------------------------
select extensions.dblink_exec('setup', $$
  insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
  select '00000000-0000-0000-0000-000000026700', '00000000-0000-0000-0004-000000026700', 'guest',
    'Filler', gen_random_uuid()
  from generate_series(1, 17)
$$);
select extensions.dblink_exec('one', 'begin');
select is(pg_temp.call('one', pg_temp.send_sql()), 'ok', 'case 2: message 20 is stored');
select extensions.dblink_send_query('two', pg_temp.send_sql());
select ok(
  pg_temp.waited_for_lock((select pid from pids where name = 'two')),
  'case 2: the other message waits'
);
select extensions.dblink_exec('one', 'commit');
select is(pg_temp.answer('two'), 'PT429', 'case 2: then it is refused');
select is(
  (select count(*)::int from public.message
    where conversation_id = '00000000-0000-0000-0004-000000026700'),
  20,
  'case 2: 20 messages are stored'
);

-- Case 3: a guest message while the host answers ---------------------------------------------------
-- The setup session does what answer_unanswered_question does: lock the item, insert the host
-- message (key share on the conversation), close the item.
select extensions.dblink_exec('setup', $$
  update public.message set created_at = now() - interval '2 hours'
    where conversation_id = '00000000-0000-0000-0004-000000026700'
$$);
select extensions.dblink_exec('setup', 'begin');
select * from extensions.dblink('setup', $$select id::text from public.unanswered_question
  where tenant_id = '00000000-0000-0000-0000-000000026700' for update$$) as t (r text);
select extensions.dblink_send_query('two', pg_temp.send_sql());
select ok(
  pg_temp.waited_for_lock((select pid from pids where name = 'two')),
  'case 3: the guest message waits on the item, holding the conversation'
);
select lives_ok(
  $test$select extensions.dblink_exec('setup', $$
    set local lock_timeout = '3s';
    insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    select tenant_id, conversation_id, 'host', 'The answer', message_id
    from public.unanswered_question where tenant_id = '00000000-0000-0000-0000-000000026700';
    update public.unanswered_question set status = 'answered'
      where tenant_id = '00000000-0000-0000-0000-000000026700';
  $$)$test$,
  'case 3: the host message does not wait on the conversation'
);
select extensions.dblink_exec('setup', 'commit');
select is(pg_temp.answer('two'), 'ok', 'case 3: the guest message is stored, no deadlock');
select results_eq(
  $$select status, count(*)::int from public.unanswered_question
    where tenant_id = '00000000-0000-0000-0000-000000026700' group by status order by status$$,
  $$values ('answered'::text, 1), ('open'::text, 1)$$,
  'case 3: and opens a new item'
);

-- Case 4: two chats opened at 2 of 3 -------------------------------------------------------------------
select is(pg_temp.call('one', pg_temp.open_sql(2)), 'ok', 'case 4: the second conversation opens');
select extensions.dblink_exec('one', 'begin');
select is(pg_temp.call('one', pg_temp.open_sql(3)), 'ok', 'case 4: the third one opens');
select extensions.dblink_send_query('two', pg_temp.open_sql(4));
select ok(
  pg_temp.waited_for_lock((select pid from pids where name = 'two')),
  'case 4: the fourth one waits on the guest'
);
select extensions.dblink_exec('one', 'commit');
select is(pg_temp.answer('two'), 'PT429', 'case 4: then it is refused');

-- Case 5: a first chat message while a booking hold is made ------------------------------------------
-- The setup session takes create_booking_hold's locks: the unit for update, then the guest.
select extensions.dblink_exec('setup', $$
  update public.conversation set created_at = now() - interval '2 days'
    where tenant_id = '00000000-0000-0000-0000-000000026700'
$$);
select extensions.dblink_exec('setup', 'begin');
select * from extensions.dblink('setup', $$select id::text from public.property_unit
  where id = '00000000-0000-0000-0002-000000026705' for update$$) as t (r text);
select extensions.dblink_send_query('two', pg_temp.open_sql(5));
select ok(
  pg_temp.waited_for_lock((select pid from pids where name = 'two')),
  'case 5: opening the chat waits on the unit'
);
select lives_ok(
  $test$select extensions.dblink_exec('setup', $$
    set local lock_timeout = '3s';
    do $d$ begin
      perform 1 from public.guest where id = '00000000-0000-0000-0003-000000026701'
        for no key update;
    end $d$;
  $$)$test$,
  'case 5: it does not hold the guest, so the hold goes on'
);
select extensions.dblink_exec('setup', 'commit');
select is(pg_temp.answer('two'), 'ok', 'case 5: the chat opens, no deadlock');

select extensions.dblink_disconnect('one');
select extensions.dblink_disconnect('two');
select extensions.dblink_exec('setup', $$
  delete from public.tenant where id = '00000000-0000-0000-0000-000000026700';
  delete from auth.users where id = '00000000-0000-0000-0000-000000026701';
$$);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
