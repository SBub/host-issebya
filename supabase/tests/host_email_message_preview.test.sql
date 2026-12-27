-- The guest message shown in the host emails (issue #314, D4, D6, D9): both context readers return
-- the latest guest message of a direct item's own conversation, never another conversation's or
-- tenant's, never a host message, and never one for an agent question.
begin;
select plan(9);
select tests.seed_two_tenants();
-- Both tenants are on Free, so a guest message opens a direct item. Start without the seeded ones.
delete from public.unanswered_question where tenant_id in (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b'
);
insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id) values
  ('00000000-0000-0000-0004-000000031401', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0003-0000000000d2', '00000000-0000-0000-0001-00000000000a',
    '00000000-0000-0000-0002-00000000000a');

-- now() is constant in this transaction, so every message gets its own created_at.
create function pg_temp.say(p_n integer, p_conversation_id uuid, p_content text, p_at interval)
returns void
language sql
as $$
  insert into public.message (
    id, tenant_id, conversation_id, role, content, client_message_id, created_at
  )
  select ('00000000-0000-0000-0005-0000003140' || lpad(p_n::text, 2, '0'))::uuid,
    c.tenant_id, c.id, 'guest', p_content, gen_random_uuid(), now() + p_at
  from public.conversation c
  where c.id = p_conversation_id
$$;
select pg_temp.say(1, '00000000-0000-0000-0004-00000000000a', 'A1 first', '1 minute');
select pg_temp.say(2, '00000000-0000-0000-0004-000000031401', 'A2 first', '2 minutes');
select pg_temp.say(3, '00000000-0000-0000-0004-00000000000a', 'A1 latest', '3 minutes');
select pg_temp.say(4, '00000000-0000-0000-0004-000000031401', 'A2 latest', '4 minutes');
select pg_temp.say(5, '00000000-0000-0000-0004-00000000000b', 'B latest', '9 minutes');

-- A host message newer than the guest's. The insert trigger sets created_at, so move it after.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values ('00000000-0000-0000-0005-000000314099', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'host', 'Host words', gen_random_uuid());
update public.message set created_at = now() + interval '8 minutes'
  where id = '00000000-0000-0000-0005-000000314099';

-- The digest of a tenant, one row per element. By conversation: the items share one created_at.
create function pg_temp.digest(p_tenant_id uuid)
returns table (conversation_id text, question text, guest_message text)
language sql
as $$
  select q.value ->> 'conversation_id', q.value ->> 'question', q.value ->> 'guest_message'
  from public.outbox_questions_waiting_email(p_tenant_id) e
  cross join lateral jsonb_array_elements(e.questions) q
  order by 1
$$;
-- The question of the single email, for the only item of a conversation.
create function pg_temp.item(p_conversation_id uuid)
returns uuid
language sql
security definer
as $$
  select id from public.unanswered_question where conversation_id = p_conversation_id
$$;
create function pg_temp.single(p_conversation_id uuid)
returns text
language sql
as $$
  select question from public.outbox_host_question_email(pg_temp.item(p_conversation_id))
$$;
grant execute on function pg_temp.digest(uuid), pg_temp.item(uuid), pg_temp.single(uuid)
  to service_role;

select set_config('role', 'service_role', true);
select results_eq(
  $$select * from pg_temp.digest('00000000-0000-0000-0000-00000000000a')$$,
  $$values
    ('00000000-0000-0000-0004-00000000000a', 'New message from the guest', 'A1 latest'),
    ('00000000-0000-0000-0004-000000031401', 'New message from the guest', 'A2 latest')$$,
  'tenant A: each item with its own latest guest message, the stored question kept, nothing of B'
);
select results_eq(
  $$select * from pg_temp.digest('00000000-0000-0000-0000-00000000000b')$$,
  $$values ('00000000-0000-0000-0004-00000000000b', 'New message from the guest', 'B latest')$$,
  'tenant B: only its own message'
);
select is(
  pg_temp.single('00000000-0000-0000-0004-00000000000a'), 'A1 latest',
  'the single email reads the latest guest message, not the newer host message'
);
select is(
  pg_temp.single('00000000-0000-0000-0004-000000031401'), 'A2 latest',
  'and that of its own conversation'
);
select is(
  pg_temp.single('00000000-0000-0000-0004-00000000000b'), 'B latest', 'and of its own tenant'
);
reset role;

-- The latest message is deleted: the one before it is the latest --------------------------------
delete from public.message where id = '00000000-0000-0000-0005-000000314003';
select set_config('role', 'service_role', true);
select is(
  (select guest_message from pg_temp.digest('00000000-0000-0000-0000-00000000000a') limit 1),
  'A1 first', 'after a delete the digest has the previous message'
);
select is(
  pg_temp.single('00000000-0000-0000-0004-00000000000a'), 'A1 first', 'and so has the single email'
);
reset role;

-- An agent question -----------------------------------------------------------------------------
delete from public.unanswered_question
  where conversation_id = '00000000-0000-0000-0004-00000000000a';
insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
  '00000000-0000-0000-0005-000000314001', 'Agent question');
select set_config('role', 'service_role', true);
select results_eq(
  $$select question, guest_message
    from pg_temp.digest('00000000-0000-0000-0000-00000000000a') limit 1$$,
  $$values ('Agent question'::text, null::text)$$,
  'an agent question has no guest message in the digest'
);
select is(
  pg_temp.single('00000000-0000-0000-0004-00000000000a'), 'Agent question',
  'and keeps its own text in the single email'
);
reset role;

select * from finish();
rollback;
