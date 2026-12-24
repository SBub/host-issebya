-- public.send_host_message: a member writes to a guest without answering a question (issue #299, D3,
-- D9). Saved once per client id, refused for everyone but a member (42501), one delayed guest email,
-- no assistant work, open questions stay open, and 20 host messages per conversation per hour, which
-- never refuse an answer.
begin;
select plan(57);
select tests.seed_two_tenants();

update public.tenant set plan = 'pro';
update public.property_unit set chat_enabled = true;

create temporary table ids (label text primary key, id uuid) on commit drop;
grant all on ids to anon, authenticated;

-- The SQLSTATE and DETAIL of a statement run as the current role, or 'ok'.
create function pg_temp.outcome(p_sql text) returns text
language plpgsql
as $$
declare
  v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_detail = pg_exception_detail;
  return sqlstate || case when sqlstate = 'PT429' then ' ' || v_detail else '' end;
end;
$$;
create function pg_temp.send_sql(
  p_content text default 'Hello',
  p_client_id uuid default gen_random_uuid(),
  p_conversation uuid default '00000000-0000-0000-0004-00000000000a'
) returns text
language sql
as $$
  select format('select public.send_host_message(%L, %L, %L)', p_conversation, p_client_id, p_content)
$$;
create function pg_temp.insert_sql(p_created_at text default 'now()') returns text
language sql
as $$
  select format($q$insert into public.message (
      tenant_id, conversation_id, role, content, client_message_id, created_at
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', 'direct', gen_random_uuid(), %s)$q$, p_created_at)
$$;

-- Function shape ---------------------------------------------------------------------------------
select ok(
  (select not prosecdef and 'search_path=""' = any (proconfig) from pg_catalog.pg_proc
    where oid = 'public.send_host_message(uuid, uuid, text)'::regprocedure),
  'send_host_message is security invoker with an empty search_path'
);
select ok(
  not has_function_privilege('anon', 'public.send_host_message(uuid, uuid, text)', 'execute'),
  'anon has no execute privilege on send_host_message'
);
select ok(
  has_function_privilege('authenticated', 'public.send_host_message(uuid, uuid, text)', 'execute'),
  'authenticated may execute send_host_message'
);

-- Members ----------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
insert into ids select 'first', (public.send_host_message(
  '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0008-000000029901',
  E' \n\tThe pool is open again. \r\n')).id;
select results_eq(
  $$select tenant_id, role, content, to_host, reply_to_message_id from public.message
    where id = (select id from ids where label = 'first')$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, 'host'::text,
    'The pool is open again.'::text, false, null::uuid)$$,
  'the owner''s message is stored trimmed, as host, for tenant A, replying to nothing'
);
select is(
  (public.send_host_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000029901', 'The pool is open again.')).id,
  (select id from ids where label = 'first'),
  'a retry returns the same message'
);
select is(
  (select count(*)::int from public.message
    where client_message_id = '00000000-0000-0000-0008-000000029901'),
  1,
  'a retry stores nothing'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(pg_temp.outcome(pg_temp.send_sql()), 'ok', 'staff can send too');

-- The guest reads it.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select role from public.message where id = (select id from ids where label = 'first')),
  'host',
  'the guest reads the host message'
);

-- The email --------------------------------------------------------------------------------------
select tests.clear_authentication();
select results_eq(
  $$select tenant_id, kind, status, send_after, payload from public.outbox
    where dedupe_key = 'guest-notify-' || (select id from ids where label = 'first')$$,
  $$select '00000000-0000-0000-0000-00000000000a'::uuid, 'guest_host_answer'::text,
    'pending'::text, now() + interval '5 minutes',
    jsonb_build_object('message_id', id, 'conversation_id', '00000000-0000-0000-0004-00000000000a')
    from ids where label = 'first'$$,
  'one pending guest email after 5 minutes, with ids only, also after the retry'
);

-- Everyone else ----------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok(
  pg_temp.send_sql(), '42501', 'conversation not found', 'the owner of tenant B is refused'
);
select throws_ok(
  pg_temp.send_sql(p_client_id => '00000000-0000-0000-0008-000000029901'),
  '42501', 'conversation not found', 'also when replaying a stored client id'
);
select is(pg_temp.outcome(pg_temp.insert_sql()), '42501', 'also by direct insert');
select throws_ok(
  pg_temp.send_sql(p_conversation => '00000000-0000-0000-0004-0000000000ff'),
  '42501', 'conversation not found', 'an unknown conversation gives the same error'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select throws_ok(pg_temp.send_sql(), '42501', 'conversation not found', 'a stranger is refused');
select throws_ok(
  pg_temp.send_sql(p_client_id => '00000000-0000-0000-0008-000000029901'),
  '42501', 'conversation not found', 'a stranger replaying is refused'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  pg_temp.send_sql(), '42501', 'conversation not found', 'the thread''s own guest is refused'
);
select throws_ok(
  pg_temp.send_sql(p_client_id => '00000000-0000-0000-0008-000000029901'),
  '42501', 'conversation not found', 'the guest replaying is refused'
);
select is(pg_temp.outcome(pg_temp.insert_sql()), '42501', 'the guest cannot insert as host');

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  pg_temp.send_sql(), '42501', 'send_host_message requires a logged-in user',
  'an agent token is refused'
);
select throws_ok(
  pg_temp.send_sql(p_client_id => '00000000-0000-0000-0008-000000029901'),
  '42501', 'send_host_message requires a logged-in user', 'an agent token replaying is refused'
);
select tests.authenticate_as_anon();
select is(
  pg_temp.outcome($$select public.send_host_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000029902', 'anon')$$),
  '42501', 'anon is refused'
);

-- Content ----------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(pg_temp.outcome(pg_temp.send_sql('   ')), '22023', 'blank content is refused');
select is(pg_temp.outcome(pg_temp.send_sql(E'\n\r\n')), '22023', 'only newlines are refused');
select is(pg_temp.outcome(pg_temp.send_sql(null)), '22023', 'null content is refused');
select is(
  pg_temp.outcome(pg_temp.send_sql(repeat('a', 4001))), '22023', '4001 characters are refused'
);
select is(pg_temp.outcome(pg_temp.send_sql(repeat('a', 4000))), 'ok', '4000 characters pass');
select is(
  pg_temp.outcome(pg_temp.send_sql(p_client_id => null)), '22023', 'a null client id is refused'
);

-- A client id of another message -----------------------------------------------------------------
select is(
  pg_temp.outcome(pg_temp.send_sql(p_client_id => '00000000-0000-0000-0007-00000000000a')),
  '23505', 'the client id of a guest message is refused'
);
select tests.clear_authentication();
insert into public.message (
  id, tenant_id, conversation_id, role, content, client_message_id, reply_to_message_id
) values (
  '00000000-0000-0000-0005-000000029901', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'host', 'An older answer',
  '00000000-0000-0000-0008-000000029903', '00000000-0000-0000-0005-00000000000a'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  pg_temp.outcome(pg_temp.send_sql(p_client_id => '00000000-0000-0000-0008-000000029903')),
  '23505', 'the client id of an answer is refused'
);
select tests.clear_authentication();
select is(
  (select count(*)::int from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a' and content = 'Hello'),
  1,
  'the refused calls stored nothing (only staff''s Hello is there)'
);

-- No assistant work ------------------------------------------------------------------------------
-- Guest message A is answered by the seeded assistant reply.
select is_empty(
  $$select * from public.unanswered_guest_messages('0 seconds')
    where conversation_id = '00000000-0000-0000-0004-00000000000a'$$,
  'the sweeper finds nothing to answer after host messages'
);
select results_eq(
  $$select id, status from public.unanswered_question
    where conversation_id = '00000000-0000-0000-0004-00000000000a'$$,
  $$values ('00000000-0000-0000-0008-00000000000a'::uuid, 'open'::text)$$,
  'no question is created and the open one stays open'
);

-- Chat off ---------------------------------------------------------------------------------------
update public.property_unit set chat_enabled = false;
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(pg_temp.outcome(pg_temp.send_sql()), 'ok', 'with chat off the host can still write');
select tests.clear_authentication();
update public.property_unit set chat_enabled = true;

-- Rate limit -------------------------------------------------------------------------------------
-- Conversation A holds exactly p_count host messages, p_age old, plus noise that never counts: host
-- messages one hour old and recent guest messages. The seeded guest message and its question stay.
create function pg_temp.fill(p_count integer, p_age interval) returns void
language sql
as $$
  delete from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a'
      and id <> '00000000-0000-0000-0005-00000000000a';
  insert into public.message (
    tenant_id, conversation_id, role, content, client_message_id, created_at
  )
  select '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'host',
    'counted', ('00000000-0000-0000-0008-0000002991' || lpad(n::text, 2, '0'))::uuid, now() - p_age
  from generate_series(1, p_count) as n;
  insert into public.message (
    tenant_id, conversation_id, role, content, client_message_id, created_at
  )
  select '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', r,
    'noise', gen_random_uuid(),
    case r when 'host' then now() - interval '1 hour' else now() - interval '1 minute' end
  from unnest(array['host', 'guest']) as r, generate_series(1, 25);
$$;

select pg_temp.fill(19, interval '20 minutes');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(pg_temp.outcome(pg_temp.send_sql()), 'ok', 'message 20 passes');
select is(pg_temp.outcome(pg_temp.send_sql()), 'PT429 2400', 'message 21 waits 40 minutes');
select is(pg_temp.outcome(pg_temp.insert_sql()), 'PT429 2400', 'a direct insert is refused too');
select is(
  pg_temp.outcome(pg_temp.insert_sql($$now() - interval '2 hours'$$)), 'PT429 2400',
  'backdating does not get past the limit'
);
select is(
  (public.send_host_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000299101', 'counted')).content,
  'counted',
  'a retry of a stored message at the limit returns it'
);
select is(
  pg_temp.outcome($$insert into public.message (
      tenant_id, conversation_id, role, content, client_message_id
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', 'again', '00000000-0000-0000-0008-000000299101')
    on conflict (conversation_id, client_message_id) do nothing$$),
  'ok',
  'a double send of a stored client id is left to the UNIQUE'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  pg_temp.outcome(pg_temp.send_sql()), 'PT429 2400', 'the limit is per conversation, not per member'
);

-- Others learn nothing about the full thread.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is(pg_temp.outcome(pg_temp.send_sql()), '42501', 'at the limit owner B gets 42501');
select is(
  pg_temp.outcome(pg_temp.insert_sql()), '42501', 'at the limit owner B''s direct insert too'
);

-- Another conversation of the same tenant.
select tests.clear_authentication();
insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id)
values ('00000000-0000-0000-0004-000000002991', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0003-0000000000d2', '00000000-0000-0000-0001-00000000000a',
  '00000000-0000-0000-0002-00000000000a');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  pg_temp.outcome(pg_temp.send_sql(p_conversation => '00000000-0000-0000-0004-000000002991')),
  'ok', 'another conversation is not limited'
);

-- An answer at the limit.
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', 'Yes, there is.',
    '00000000-0000-0000-0008-000000029904', false
  ) ->> 'status',
  'answered',
  'at the limit an open question can still be answered'
);
select is(
  (select status from public.unanswered_question
    where id = '00000000-0000-0000-0008-00000000000a'),
  'answered', 'and the question is closed'
);
select is(
  pg_temp.outcome($$insert into public.message (
      tenant_id, conversation_id, role, content, client_message_id, reply_to_message_id
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', 'more', gen_random_uuid(), '00000000-0000-0000-0005-00000000000a')$$),
  'PT429 2400',
  'a reply to a closed question is limited'
);

-- An answer counts for the free messages after it.
select tests.clear_authentication();
select pg_temp.fill(18, interval '20 minutes');
update public.unanswered_question set status = 'dismissed' where status = 'open'
  and conversation_id = '00000000-0000-0000-0004-00000000000a';
insert into public.message (
  id, tenant_id, conversation_id, role, content, client_message_id
) values (
  '00000000-0000-0000-0005-000000029902', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'guest', 'And a crib?',
  '00000000-0000-0000-0008-000000029905'
);
insert into public.unanswered_question (id, tenant_id, conversation_id, message_id, question)
values ('00000000-0000-0000-0008-000000029906', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000029902', 'Crib?');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000029906', 'Yes.', '00000000-0000-0000-0008-000000029907', false
  ) ->> 'status',
  'answered', 'the answer is message 19'
);
select is(pg_temp.outcome(pg_temp.send_sql()), 'ok', 'a free message is message 20');
select is(pg_temp.outcome(pg_temp.send_sql()), 'PT429 2400', 'the answer counted');

-- Only the last hour counts.
select tests.clear_authentication();
select pg_temp.fill(19, interval '59 minutes 59.5 seconds');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(pg_temp.outcome(pg_temp.insert_sql()), 'ok', 'message 20 by direct insert passes');
select is(pg_temp.outcome(pg_temp.send_sql()), 'PT429 1', 'the wait is at least 1 second');
select tests.clear_authentication();
select pg_temp.fill(20, interval '1 hour');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(pg_temp.outcome(pg_temp.send_sql()), 'ok', 'messages one hour old no longer count');

-- Backdating.
select is(
  pg_temp.outcome(pg_temp.insert_sql($$now() - interval '2 days'$$)), 'ok',
  'a backdated direct insert is accepted'
);
select is(
  (select created_at from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a' and content = 'direct'),
  now(),
  'but stored with now()'
);

-- The service role and postgres are not limited, and keep their created_at.
select tests.clear_authentication();
select pg_temp.fill(20, interval '10 minutes');
select is(
  pg_temp.outcome(pg_temp.insert_sql($$now() - interval '3 hours'$$)), 'ok',
  'an insert without a user is not limited'
);
select is(
  (select created_at from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a' and content = 'direct'),
  now() - interval '3 hours',
  'and keeps its created_at'
);

-- Tenant B.
select is(
  (select count(*)::int from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000b'),
  2,
  'conversation B is untouched'
);

select * from finish();
rollback;
