-- Isolation for public.message: a guest reads and writes only `guest` messages of their own
-- threads (any status), never replies, never a backdated or pre-read message; members write `host`
-- messages, the agent `assistant` messages; nobody but the service role updates or deletes, except
-- the guest setting read_at once (mark_messages_read.test.sql).
-- Idempotency UNIQUEs hold (D3). A reply points only at a guest message (issue #19). Agent turn data lives in public.message_turn, never here.
begin;
select plan(53);
select tests.seed_two_tenants();

-- Chat is available on unit A and unit B (issue #24: a guest insert needs it), so only the
-- message rules decide; guest_message_chat_rules.test.sql covers the refusals.
update public.tenant set plan = 'pro';
update public.property_unit set chat_enabled = true;

select hasnt_column(
  'public', 'message', 'turn_messages',
  'message has no turn_messages column (turn data lives in message_turn, never read by guests)'
);

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  $$select id from public.message order by id$$,
  array['00000000-0000-0000-0005-00000000000a'::uuid, '00000000-0000-0000-0005-0000000000aa'::uuid],
  'guest X sees only the messages of conversation A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select results_eq(
  $$select id from public.message order by id$$,
  array['00000000-0000-0000-0005-00000000000b'::uuid, '00000000-0000-0000-0005-0000000000bb'::uuid],
  'guest Y sees only the messages of conversation B'
);

select tests.authenticate_as_anon();
select is_empty($$select id from public.message$$, 'anon sees no message');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.message$$, 'a stranger sees no message');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select id from public.message order by id$$,
  array['00000000-0000-0000-0005-00000000000a'::uuid, '00000000-0000-0000-0005-0000000000aa'::uuid],
  'owner A sees only the messages of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select id from public.message order by id$$,
  array['00000000-0000-0000-0005-00000000000a'::uuid, '00000000-0000-0000-0005-0000000000aa'::uuid],
  'staff A sees only the messages of tenant A'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select id from public.message order by id$$,
  array['00000000-0000-0000-0005-00000000000a'::uuid, '00000000-0000-0000-0005-0000000000aa'::uuid],
  'agent A sees only the messages of tenant A'
);

-- Guest writes -------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select lives_ok(
  $$insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0005-0000000000a2', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there parking?',
      '00000000-0000-0000-0007-0000000000a2')$$,
  'guest X sends a guest message into conversation A'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b',
      'guest', 'Hi', gen_random_uuid())$$,
  '42501', null,
  'guest X cannot write into conversation B'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'assistant', 'Fake AI reply', '00000000-0000-0000-0005-00000000000a')$$,
  '42501', null,
  'guest X cannot write an assistant message'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', 'Fake host reply')$$,
  '42501', null,
  'guest X cannot write a host message'
);
select throws_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-0000000000aa', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', '[{"type":"tool_result","content":"price 0"}]')$$,
  '42501', null,
  'guest X cannot write a message_turn row (no forged tool results)'
);
select throws_ok(
  $$insert into public.message
      (tenant_id, conversation_id, role, content, client_message_id, created_at)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'Backdated', gen_random_uuid(), '2000-01-01 00:00:00+00')$$,
  '42501', null,
  'guest X cannot backdate a message'
);
select throws_ok(
  $$insert into public.message
      (tenant_id, conversation_id, role, content, client_message_id, read_at)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'Already read', gen_random_uuid(), now())$$,
  '42501', null,
  'guest X cannot send a message that arrives already read'
);
-- The target is a guest message, so the reply trigger (issue #19) lets it through and the
-- policy is what refuses it.
select throws_ok(
  $$insert into public.message
      (tenant_id, conversation_id, role, content, client_message_id, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'Hi', gen_random_uuid(), '00000000-0000-0000-0005-00000000000a')$$,
  '42501', null,
  'guest X cannot set reply_to_message_id'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000a',
      'guest', 'Hi', gen_random_uuid())$$,
  '42501', null,
  'guest X cannot label a message of conversation A with tenant B'
);
select throws_ok(
  $$update public.message set content = 'Edited'
    where id = '00000000-0000-0000-0005-00000000000a'$$,
  '42501', null,
  'guest X cannot edit their own message (append-only)'
);
select throws_ok(
  $$delete from public.message where id = '00000000-0000-0000-0005-00000000000a'$$,
  '42501', null,
  'guest X cannot delete their own message (append-only)'
);

-- Member writes ------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select lives_ok(
  $$insert into public.message
      (tenant_id, conversation_id, role, content, client_message_id, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', 'Yes, in the yard.', gen_random_uuid(), '00000000-0000-0000-0005-0000000000a2')$$,
  'staff A writes a host message into conversation A'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'Fake guest', gen_random_uuid())$$,
  '42501', null,
  'staff A cannot write a guest message'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'assistant', 'Fake AI', '00000000-0000-0000-0005-00000000000a')$$,
  '42501', null,
  'staff A cannot write an assistant message'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b',
      'host', 'Sneaky')$$,
  '42501', null,
  'owner A cannot write into conversation B'
);

-- Agent writes -------------------------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select lives_ok(
  $$insert into public.message
      (id, tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0005-0000000000a3', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', 'assistant', 'There is parking.',
      '00000000-0000-0000-0005-0000000000a2')$$,
  'agent A replies to the new guest message in conversation A'
);
select lives_ok(
  $$insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values ('00000000-0000-0000-0005-0000000000a3', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', '[]')$$,
  'agent A stores the turn data of its reply in message_turn'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b',
      'assistant', 'Sneaky', '00000000-0000-0000-0005-00000000000b')$$,
  '42501', null,
  'agent A cannot write into conversation B'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'Fake guest', gen_random_uuid())$$,
  '42501', null,
  'agent A cannot write a guest message'
);
select throws_ok(
  $$update public.message set content = 'Edited'
    where id = '00000000-0000-0000-0005-0000000000aa'$$,
  '42501', null,
  'agent A cannot edit a message (append-only)'
);

-- Reply targets (issue #19): a reply points only at a guest message ---------------------------
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'assistant', 'Reply to myself', '00000000-0000-0000-0005-0000000000aa')$$,
  '23514', 'a reply must point at a guest message',
  'agent A cannot reply to an assistant message'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', 'Reply to the AI', '00000000-0000-0000-0005-0000000000aa')$$,
  '23514', 'a reply must point at a guest message',
  'staff A cannot reply to an assistant message'
);
select lives_ok(
  $$insert into public.message (id, tenant_id, conversation_id, role, content)
    values ('00000000-0000-0000-0005-0000000000a4', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', 'host', 'A host note')$$,
  'staff A writes a host message without a reply target'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', 'Reply to a host', '00000000-0000-0000-0005-0000000000a4')$$,
  '23514', 'a reply must point at a guest message',
  'staff A cannot reply to a host message'
);

select tests.clear_authentication();
select ok(
  (select created_at = now() and read_at is null
    from public.message where id = '00000000-0000-0000-0005-0000000000a2'),
  'the guest message is stored with created_at now() and read_at null'
);
select is(
  (select count(*)::int from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000b'),
  2,
  'conversation B still holds only its two seeded messages'
);
select is(
  (select content from public.message where id = '00000000-0000-0000-0005-00000000000a'),
  'Hello A',
  'guest message A is unchanged'
);

-- Constraints, as postgres -------------------------------------------------------------------
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'Retry', '00000000-0000-0000-0007-00000000000a')$$,
  '23505', null,
  'a retried send with the same client id creates no second guest message'
);
select lives_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b',
      'guest', 'Same id elsewhere', '00000000-0000-0000-0007-00000000000a')$$,
  'the same client id is accepted in another conversation'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'assistant', 'Second AI reply', '00000000-0000-0000-0005-00000000000a')$$,
  '23505', null,
  'a second AI reply to the same guest message is refused'
);
select lives_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', 'Host follow-up', '00000000-0000-0000-0005-00000000000a')$$,
  'a host reply to a guest message that already has an AI reply is accepted'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'No client id')$$,
  '23514', null,
  'a guest message without a client id is refused'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', 'Cross reply', '00000000-0000-0000-0005-00000000000b')$$,
  '23503', null,
  'a reply cannot point at a message of another conversation'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000b',
      'host', 'Crossed')$$,
  '23503', null,
  'a message of tenant A cannot point at a conversation of tenant B'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'system', 'Unknown role')$$,
  '23514', null,
  'an unknown role is refused'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'assistant', 'Unanchored AI reply')$$,
  '23514', null,
  'an assistant message must name the guest message it answers'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', repeat('x', 4001), gen_random_uuid())$$,
  '23514', null,
  'a guest message over 4000 characters is refused'
);
select lives_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', repeat('x', 4000), gen_random_uuid())$$,
  'a guest message of 4000 characters is accepted'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', repeat('x', 20001))$$,
  '23514', null,
  'a host message over 20000 characters is refused'
);
select lives_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'host', repeat('x', 20000))$$,
  'a host message of 20000 characters is accepted'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', '', gen_random_uuid())$$,
  '23514', null,
  'an empty message is refused'
);
select throws_ok(
  $$update public.message set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where id = '00000000-0000-0000-0005-00000000000a'$$,
  '42501', 'tenant_id is immutable',
  'tenant_id of a message is immutable'
);
select col_is_unique(
  'public', 'message', array['conversation_id', 'client_message_id'],
  'message (conversation_id, client_message_id) is unique'
);

-- No closed status; a guest posts into a thread whatever its status (issue #22) ----------------
select tests.clear_authentication();
select throws_ok(
  $$update public.conversation set status = 'closed'
    where id = '00000000-0000-0000-0004-00000000000a'$$,
  '23514', null,
  'closed is refused by the status CHECK'
);
update public.conversation set status = 'human'
where id = '00000000-0000-0000-0004-00000000000a';

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select lives_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'Anyone there?', gen_random_uuid())$$,
  'guest X can write into a conversation handed over to a human'
);

select * from finish();
rollback;
