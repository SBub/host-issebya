-- public.save_assistant_reply (issue #32, D3): the agent saves exactly one reply, with its turn
-- data, per guest message of its own conversation; a repeat returns the stored reply.
begin;
select plan(13);
select tests.seed_two_tenants();

-- A fresh unanswered guest message in conversation A.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values (
  '00000000-0000-0000-0005-000000000a31', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'guest', 'What time is check-in?',
  '00000000-0000-0000-0007-000000000a31'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select role, tenant_id, conversation_id, reply_to_message_id, content
    from public.save_assistant_reply(
      '00000000-0000-0000-0005-000000000a31',
      'Check-in is at 15:00.',
      '{"messages":[],"model":"test-model","input_tokens":10,"output_tokens":5,"fallback":false}'
    )$$,
  $$values ('assistant'::text, '00000000-0000-0000-0000-00000000000a'::uuid,
    '00000000-0000-0000-0004-00000000000a'::uuid, '00000000-0000-0000-0005-000000000a31'::uuid,
    'Check-in is at 15:00.'::text)$$,
  'the first save stores an assistant reply to the guest message in tenant A'
);
select is(
  (select id from public.save_assistant_reply(
    '00000000-0000-0000-0005-000000000a31', 'A different answer', '{"fallback":true}'
  )),
  (select id from public.message
    where reply_to_message_id = '00000000-0000-0000-0005-000000000a31' and role = 'assistant'),
  'a second save returns the stored reply'
);
select is(
  (select content from public.save_assistant_reply(
    '00000000-0000-0000-0005-000000000a31', 'A third answer', '{}'
  )),
  'Check-in is at 15:00.',
  'a repeat never changes the stored reply'
);
select throws_ok(
  $$select public.save_assistant_reply('00000000-0000-0000-0005-00000000000b', 'Sneaky', '{}')$$,
  '42501', 'message not found',
  'a guest message of another conversation is not found'
);
select throws_ok(
  $$select public.save_assistant_reply('00000000-0000-0000-0005-0000000000aa', 'Echo', '{}')$$,
  '23514', 'a reply must point at a guest message',
  'a reply to an assistant message hits the reply trigger'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.message
    where reply_to_message_id = '00000000-0000-0000-0005-000000000a31' and role = 'assistant'),
  1,
  'exactly one assistant reply exists'
);
select is(
  (select count(*)::int from public.message_turn t
    join public.message m on m.id = t.message_id
    where m.reply_to_message_id = '00000000-0000-0000-0005-000000000a31'),
  1,
  'exactly one turn exists'
);
select is(
  (select t.turn_messages from public.message_turn t
    join public.message m on m.id = t.message_id
    where m.reply_to_message_id = '00000000-0000-0000-0005-000000000a31'),
  '{"messages":[],"model":"test-model","input_tokens":10,"output_tokens":5,"fallback":false}'::jsonb,
  'the turn holds the jsonb of the first save'
);

-- Callers that are not a conversation agent --------------------------------------------------
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values (
  '00000000-0000-0000-0005-000000000a32', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'guest', 'And check-out?',
  '00000000-0000-0000-0007-000000000a32'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$select public.save_assistant_reply('00000000-0000-0000-0005-000000000a32', 'Noon.', '{}')$$,
  '42501', 'save_assistant_reply requires an agent token',
  'a tenant-only agent token cannot save a reply'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.save_assistant_reply('00000000-0000-0000-0005-000000000a32', 'Noon.', '{}')$$,
  '42501', 'save_assistant_reply requires an agent token',
  'guest X cannot post an assistant reply in their own thread'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.save_assistant_reply('00000000-0000-0000-0005-000000000a32', 'Noon.', '{}')$$,
  '42501', 'save_assistant_reply requires an agent token',
  'owner A cannot post an assistant reply'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select public.save_assistant_reply('00000000-0000-0000-0005-000000000a32', 'Noon.', '{}')$$,
  '42501', null,
  'anon cannot execute save_assistant_reply'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.message
    where reply_to_message_id = '00000000-0000-0000-0005-000000000a32'),
  0,
  'nobody but the conversation agent replied'
);

select * from finish();
rollback;
