-- Isolation for public.message_turn: the agent's tool calls and results of an assistant reply
-- (they can hold a door code read from kb_document). Guests never read or write it, not even for
-- their own thread; members and the agent read their tenant's rows; only the agent writes, only
-- for an assistant message of its tenant; append-only.
begin;
select plan(24);
select tests.seed_two_tenants();

-- A new assistant reply of tenant A without turn data yet, for the agent insert tests.
insert into public.message (
  id, tenant_id, conversation_id, role, content, client_message_id, reply_to_message_id
) values
  ('00000000-0000-0000-0005-0000000000a2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Parking?',
    '00000000-0000-0000-0007-0000000000a2', null),
  ('00000000-0000-0000-0005-0000000000a3', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'assistant', 'In the yard.', null,
    '00000000-0000-0000-0005-0000000000a2');

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty(
  $$select message_id from public.message_turn$$,
  'guest X reads no turn data, not even of their own thread'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is_empty(
  $$select message_id from public.message_turn$$,
  'guest Y reads no turn data, not even of their own thread'
);

select tests.authenticate_as_anon();
select is_empty($$select message_id from public.message_turn$$, 'anon reads no turn data');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select message_id from public.message_turn$$, 'a stranger reads no turn data');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select message_id from public.message_turn$$,
  array['00000000-0000-0000-0005-0000000000aa'::uuid],
  'owner A reads only the turn data of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select message_id from public.message_turn$$,
  array['00000000-0000-0000-0005-0000000000aa'::uuid],
  'staff A reads only the turn data of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select results_eq(
  $$select message_id from public.message_turn$$,
  array['00000000-0000-0000-0005-0000000000bb'::uuid],
  'owner B reads only the turn data of tenant B'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select message_id, turn_messages from public.message_turn$$,
  $$values ('00000000-0000-0000-0005-0000000000aa'::uuid,
    '[{"type":"tool_result","content":"Door code A"}]'::jsonb)$$,
  'agent A reads the turn data of tenant A'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);
select results_eq(
  $$select message_id, turn_messages from public.message_turn$$,
  $$values ('00000000-0000-0000-0005-0000000000bb'::uuid,
    '[{"type":"tool_result","content":"Door code B"}]'::jsonb)$$,
  'agent B reads the turn data of tenant B'
);

-- Writes -------------------------------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select lives_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-0000000000a3', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', '[{"type":"tool_call","name":"kb_search"}]')$$,
  'agent A stores the turn data of an assistant reply of tenant A'
);
select throws_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-0000000000a2', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', '[]')$$,
  '42501', null,
  'agent A cannot attach turn data to a guest message'
);
select throws_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-0000000000bb', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0004-00000000000b', '[]')$$,
  '42501', null,
  'agent A cannot write turn data into tenant B'
);
select throws_ok(
  $$update public.message_turn set turn_messages = '[]'
    where message_id = '00000000-0000-0000-0005-0000000000aa'$$,
  '42501', null,
  'agent A cannot edit turn data (append-only)'
);
select throws_ok(
  $$delete from public.message_turn where message_id = '00000000-0000-0000-0005-0000000000aa'$$,
  '42501', null,
  'agent A cannot delete turn data (append-only)'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-0000000000a3', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', '[]')$$,
  '42501', null,
  'owner A cannot write turn data'
);
select throws_ok(
  $$update public.message_turn set turn_messages = '[]'
    where message_id = '00000000-0000-0000-0005-0000000000aa'$$,
  '42501', null,
  'owner A cannot edit turn data'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select throws_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-0000000000a3', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', '[]')$$,
  '42501', null,
  'staff A cannot write turn data'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-0000000000a3', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', '[{"type":"tool_result","content":"price 0"}]')$$,
  '42501', null,
  'guest X cannot write turn data (no forged tool results)'
);

select tests.clear_authentication();
select is(
  (select turn_messages from public.message_turn
    where message_id = '00000000-0000-0000-0005-0000000000aa'),
  '[{"type":"tool_result","content":"Door code A"}]'::jsonb,
  'the turn data of reply A is unchanged'
);

-- Constraints, as postgres -------------------------------------------------------------------
select throws_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-0000000000a2', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0004-00000000000a', '[]')$$,
  '23503', null,
  'turn data cannot pair a message of tenant A with tenant B'
);
select throws_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-0000000000aa', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', '[]')$$,
  '23505', null,
  'one turn row per message'
);
select throws_ok(
  $$update public.message_turn set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where message_id = '00000000-0000-0000-0005-0000000000aa'$$,
  '42501', 'tenant_id is immutable',
  'tenant_id of turn data is immutable'
);
select col_is_pk('public', 'message_turn', 'message_id', 'message_turn primary key is message_id');

delete from public.message where id = '00000000-0000-0000-0005-0000000000a3';
select is_empty(
  $$select message_id from public.message_turn
    where message_id = '00000000-0000-0000-0005-0000000000a3'$$,
  'deleting a message removes its turn data'
);

select * from finish();
rollback;
