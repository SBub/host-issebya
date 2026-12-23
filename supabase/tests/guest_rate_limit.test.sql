-- The guest rate limits, enforced in the database on every plan (issue #267, D3): 20 guest messages
-- per conversation per hour and 3 new conversations per guest per 24 hours, refused with PT429 and
-- the seconds to wait in DETAIL; nobody else's rows count and nobody else learns about them.
begin;
select plan(25);
select tests.seed_two_tenants();
update public.property_unit set chat_enabled = true;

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
create function pg_temp.insert_sql() returns text
language sql
as $$
  select $q$insert into public.message (
      tenant_id, conversation_id, role, content, client_message_id
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'direct', gen_random_uuid())$q$
$$;
create function pg_temp.send_sql() returns text
language sql
as $$
  select $q$select public.send_guest_message(
    '00000000-0000-0000-0004-00000000000a', gen_random_uuid(), 'function')$q$
$$;
-- Conversation A holds exactly p_count guest messages, p_age old, plus noise that never counts:
-- old guest messages, host and assistant messages.
create function pg_temp.fill(p_count integer, p_age interval) returns void
language sql
as $$
  delete from public.message where conversation_id = '00000000-0000-0000-0004-00000000000a';
  insert into public.message (
    tenant_id, conversation_id, role, content, client_message_id, created_at
  )
  select '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'guest',
    'counted', ('00000000-0000-0000-0008-0000002671' || lpad(n::text, 2, '0'))::uuid, now() - p_age
  from generate_series(1, p_count) as n;
  insert into public.message (
    tenant_id, conversation_id, role, content, client_message_id, created_at
  )
  select '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'guest',
    'old', gen_random_uuid(), now() - interval '1 hour'
  from generate_series(1, 25);
  insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
  select m.tenant_id, m.conversation_id, r, 'noise', m.id
  from public.message m, unnest(array['host', 'assistant']) as r
  where m.conversation_id = '00000000-0000-0000-0004-00000000000a' and m.content = 'old';
$$;

-- Messages, on Free --------------------------------------------------------------------------------
select pg_temp.fill(19, interval '20 minutes');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(pg_temp.outcome(pg_temp.send_sql()), 'ok', 'Free: message 20 passes');
select is(pg_temp.outcome(pg_temp.send_sql()), 'PT429 2400', 'Free: message 21 waits 40 minutes');
select is(pg_temp.outcome(pg_temp.insert_sql()), 'PT429 2400', 'Free: a direct insert is refused too');
select is(
  (public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000267101', 'counted')).content,
  'counted',
  'a retry of a stored message at the limit returns it'
);
select is(
  pg_temp.outcome($$insert into public.message (
      tenant_id, conversation_id, role, content, client_message_id
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'again', '00000000-0000-0000-0008-000000267101')
    on conflict (conversation_id, client_message_id) do nothing$$),
  'ok',
  'a double send of a stored client id is left to the UNIQUE'
);

-- Another guest --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is(
  pg_temp.outcome(pg_temp.insert_sql()), '42501',
  'guest Y in guest X''s full thread gets the RLS refusal, not the rate state'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(pg_temp.outcome(pg_temp.insert_sql()), '42501', 'so does the owner');

-- Messages, on Pro -----------------------------------------------------------------------------------
select tests.clear_authentication();
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';
select pg_temp.fill(19, interval '59 minutes 59.5 seconds');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(pg_temp.outcome(pg_temp.insert_sql()), 'ok', 'Pro: message 20 passes');
select is(pg_temp.outcome(pg_temp.insert_sql()), 'PT429 1', 'Pro: message 21 waits at least 1 second');
select is(pg_temp.outcome(pg_temp.send_sql()), 'PT429 1', 'Pro: through the function too');

-- Only the last hour counts ---------------------------------------------------------------------------
select tests.clear_authentication();
select pg_temp.fill(20, interval '1 hour');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(pg_temp.outcome(pg_temp.send_sql()), 'ok', 'messages one hour old no longer count');

-- With more than 20 stored (written without a user), the wait runs to the 20th newest.
select tests.clear_authentication();
select pg_temp.fill(20, interval '10 minutes');
insert into public.message (tenant_id, conversation_id, role, content, client_message_id, created_at)
  values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'guest',
    'oldest', gen_random_uuid(), now() - interval '50 minutes');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  pg_temp.outcome(pg_temp.send_sql()), 'PT429 3000', 'the wait is the time until a message fits again'
);

-- A full thread does not limit another guest's thread on the same unit.
select tests.clear_authentication();
insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id)
values ('00000000-0000-0000-0004-000000002671', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0003-0000000000d2', '00000000-0000-0000-0001-00000000000a',
  '00000000-0000-0000-0002-00000000000a');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is(
  pg_temp.outcome($$select public.send_guest_message(
    '00000000-0000-0000-0004-000000002671', gen_random_uuid(), 'mine')$$),
  'ok',
  'another guest''s messages never count'
);

-- Conversations ---------------------------------------------------------------------------------------
select tests.clear_authentication();
insert into public.guest (id, user_id, name) values (
  '00000000-0000-0000-0003-0000000000c1', '00000000-0000-0000-0000-0000000000c1', 'Stranger'
);
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency, chat_enabled
)
select ('00000000-0000-0000-0002-00000000267' || n)::uuid, '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Limit unit ' || n, 2, 9000, 'EUR', true
from generate_series(1, 5) as n;
create function pg_temp.open_sql(p_n integer) returns text
language sql
as $$
  select format(
    'select public.ensure_conversation(%L)', '00000000-0000-0000-0002-00000000267' || p_n
  )
$$;
create function pg_temp.insert_conversation_sql(p_n integer, p_created_at text) returns text
language sql
as $$
  select format(
    $q$insert into public.conversation (
        tenant_id, guest_id, property_id, property_unit_id, created_at
      ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
        '00000000-0000-0000-0001-00000000000a', %L, %s)$q$,
    '00000000-0000-0000-0002-00000000267' || p_n, p_created_at
  )
$$;

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is(pg_temp.outcome(pg_temp.open_sql(1)), 'ok', 'first conversation');
select is(
  pg_temp.outcome(pg_temp.insert_conversation_sql(2, $$now() - interval '2 days'$$)), '42501',
  'a backdated conversation is refused'
);
select is(pg_temp.outcome(pg_temp.open_sql(2)), 'ok', 'second conversation');
select is(pg_temp.outcome(pg_temp.open_sql(3)), 'ok', 'third conversation');
select is(pg_temp.outcome(pg_temp.open_sql(4)), 'PT429 86400', 'the fourth in 24 hours is refused');
select is(
  pg_temp.outcome(pg_temp.insert_conversation_sql(4, 'now()')), 'PT429 86400',
  'also by direct insert'
);
select is(pg_temp.outcome(pg_temp.open_sql(1)), 'ok', 'an existing thread still opens at the limit');
select is(
  (select count(*)::int from public.conversation
    where guest_id = '00000000-0000-0000-0003-0000000000c1'),
  3,
  'three conversations are stored'
);

-- Another guest is not affected, and cannot open one in this guest's name.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(pg_temp.outcome(pg_temp.open_sql(4)), 'ok', 'guest X opens the same unit');
select is(
  pg_temp.outcome(pg_temp.insert_conversation_sql(4, 'now()')), '42501',
  'guest X inserting for the limited guest gets the RLS refusal'
);

select tests.clear_authentication();
update public.conversation set created_at = now() - interval '19 hours'
  where guest_id = '00000000-0000-0000-0003-0000000000c1';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is(pg_temp.outcome(pg_temp.open_sql(4)), 'PT429 18000', 'the wait is 5 hours after 19');
select tests.clear_authentication();
update public.conversation set created_at = now() - interval '24 hours'
  where guest_id = '00000000-0000-0000-0003-0000000000c1';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is(pg_temp.outcome(pg_temp.open_sql(4)), 'ok', 'after 24 hours a new one opens');

select * from finish();
rollback;
