-- The per-conversation agent token (issue #32, D4): {"role": "authenticated", "tenant_id": ...,
-- "conversation_id": ..., no sub}. It reads and writes only its own conversation's thread, turns
-- and guest memory, reads the tenant-wide facts, never another conversation of the same tenant,
-- never another tenant, and a user token with the same claims is never an agent.
begin;
select plan(22);
select tests.seed_two_tenants();

-- Conversation A2: guest Y on property A (tenant A), with a guest message, an assistant reply and
-- its turn data, and guest Y's memory in tenant A.
insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id) values (
  '00000000-0000-0000-0004-0000000000a2', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0003-0000000000d2', '00000000-0000-0000-0001-00000000000a',
  '00000000-0000-0000-0002-00000000000a'
);
insert into public.message (
  id, tenant_id, conversation_id, role, content, client_message_id, reply_to_message_id
) values
  ('00000000-0000-0000-0005-000000000a21', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-0000000000a2', 'guest', 'Hello from Y',
    '00000000-0000-0000-0007-000000000a21', null),
  ('00000000-0000-0000-0005-000000000a22', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-0000000000a2', 'assistant', 'Hi Y', null,
    '00000000-0000-0000-0005-000000000a21');
insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages) values (
  '00000000-0000-0000-0005-000000000a22', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-0000000000a2', '[{"type":"tool_result","content":"Door code A2"}]'
);
insert into public.guest_memory (tenant_id, guest_id, preferences_summary) values (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000d2',
  'Guest Y arrives late.'
);
-- A fresh guest message in A2 the agent of A could try to answer.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values (
  '00000000-0000-0000-0005-000000000a23', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-0000000000a2', 'guest', 'Door code?',
  '00000000-0000-0000-0007-000000000a23'
);

-- Token (tenant A, conversation A) -------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  (select private.agent_conversation_id()),
  '00000000-0000-0000-0004-00000000000a'::uuid,
  'private.agent_conversation_id() returns the conversation claim of an agent token'
);
select results_eq(
  $$select id from public.conversation$$,
  array['00000000-0000-0000-0004-00000000000a'::uuid],
  'the agent reads its own conversation only, not A2'
);
select set_eq(
  $$select id from public.message$$,
  array['00000000-0000-0000-0005-00000000000a'::uuid, '00000000-0000-0000-0005-0000000000aa'::uuid],
  'the agent reads the messages of conversation A only, not those of A2'
);
select results_eq(
  $$select message_id from public.message_turn$$,
  array['00000000-0000-0000-0005-0000000000aa'::uuid],
  'the agent reads the turn data of conversation A only, not the door code of A2'
);
select set_eq(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000a')$$,
  array[
    'tenant', 'property', 'property_unit', 'conversation', 'message', 'message_turn', 'kb_document',
    'guest_memory', 'unanswered_question'
  ],
  'the agent reads tenant A in every table it needs'
);
select results_eq(
  $$select id from public.kb_document$$,
  array['00000000-0000-0000-0006-00000000000a'::uuid],
  'the knowledge base stays tenant-wide'
);
select is_empty(
  $$select tests.tables_with_rows_of_tenant('00000000-0000-0000-0000-00000000000b')$$,
  'the agent sees no row of tenant B'
);
select results_eq(
  $$select id from public.guest$$,
  array['00000000-0000-0000-0003-0000000000d1'::uuid],
  'the agent reads guest X only, not guest Y of A2'
);
select results_eq(
  $$select guest_id from public.guest_memory$$,
  array['00000000-0000-0000-0003-0000000000d1'::uuid],
  'the agent reads the memory of guest X only, not guest Y'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-0000000000a2',
      'assistant', 'Sneaky', '00000000-0000-0000-0005-000000000a23')$$,
  '42501', null,
  'the agent cannot post an assistant message into A2'
);
select throws_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-000000000a22', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-0000000000a2', '[]')$$,
  '42501', null,
  'the agent cannot write turn data into A2'
);
select is_empty(
  $$update public.conversation set status = 'waiting_for_host'
    where id = '00000000-0000-0000-0004-0000000000a2' returning id$$,
  'the agent updating the status of A2 affects no row'
);
select is_empty(
  $$update public.guest_memory set preferences_summary = 'Spy'
    where guest_id = '00000000-0000-0000-0003-0000000000d2' returning guest_id$$,
  'the agent updating the memory of guest Y of A2 affects no row'
);
select throws_ok(
  $$select public.save_assistant_reply('00000000-0000-0000-0005-000000000a23', 'Sneaky', '{}')$$,
  '42501', 'message not found',
  'the agent cannot save a reply to a guest message of A2'
);

-- Mismatched pair: tenant A with conversation B ---------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000b'
);
select is_empty($$select id from public.conversation$$, 'a mismatched pair sees no conversation');
select is_empty($$select id from public.message$$, 'a mismatched pair sees no message');

-- A user token with the agent claims is never an agent ----------------------------------------
select set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', '00000000-0000-0000-0000-0000000000c1',
    'role', 'authenticated',
    'tenant_id', '00000000-0000-0000-0000-00000000000a',
    'conversation_id', '00000000-0000-0000-0004-0000000000a2'
  )::text,
  true
);
select set_config('role', 'authenticated', true);
select ok(
  (select private.agent_conversation_id()) is null,
  'private.agent_conversation_id() ignores the claim when sub is present'
);
select is_empty(
  $$select id from public.message where conversation_id = '00000000-0000-0000-0004-0000000000a2'$$,
  'a user token with agent claims reads no message of A2'
);
select throws_ok(
  $$select public.save_assistant_reply('00000000-0000-0000-0005-000000000a23', 'Sneaky', '{}')$$,
  '42501', 'save_assistant_reply requires an agent token',
  'a user token with agent claims cannot save an assistant reply'
);

-- A conversation claim without tenant_id -----------------------------------------------------
select set_config(
  'request.jwt.claims',
  '{"role":"authenticated","conversation_id":"00000000-0000-0000-0004-00000000000a"}',
  true
);
select ok(
  (select private.agent_conversation_id()) is null,
  'private.agent_conversation_id() is null without a tenant_id claim'
);
select is_empty($$select id from public.message$$, 'a conversation claim alone reads no message');

select tests.clear_authentication();
select is(
  (select count(*)::int from public.message
    where conversation_id = '00000000-0000-0000-0004-0000000000a2' and role = 'assistant'),
  1,
  'A2 still has only its own assistant reply'
);

select * from finish();
rollback;
