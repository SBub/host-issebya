-- answer_unanswered_question after the M2.1 nits (issue #66, D3, D9): a repeat client_message_id
-- counts only when the stored host message replies to this question's guest message, and a
-- client_message_id already used by another message of the conversation (another question's host
-- reply, or a guest message) is refused with 23505 while the question stays open.
begin;
select plan(14);
select tests.seed_two_tenants();

-- Conversation A: guest messages G1, G2 with open questions Q1, Q2, and G3 holding client id Y.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values
  ('00000000-0000-0000-0005-000000000b61', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a pool?',
    '00000000-0000-0000-0007-000000000b61'),
  ('00000000-0000-0000-0005-000000000b62', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a gym?',
    '00000000-0000-0000-0007-000000000b62'),
  ('00000000-0000-0000-0005-000000000b63', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Thanks.',
    '00000000-0000-0000-0009-000000000b6f');
insert into public.unanswered_question (id, tenant_id, conversation_id, message_id, question)
values
  ('00000000-0000-0000-0008-000000000b61', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000b61',
    'Is there a pool?'),
  ('00000000-0000-0000-0008-000000000b62', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000b62',
    'Is there a gym?');

-- Item 2: an id that answered Q1 is not an answer to Q2 ---------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
create temp table q1_answer on commit drop as
  select public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000b61', 'Yes.', '00000000-0000-0000-0009-000000000b6a', false
  ) as result;
select is(
  (select result ->> 'status' from q1_answer), 'answered',
  'Q1 is answered with client id X'
);
select throws_ok(
  $$select public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000b62', 'No.', '00000000-0000-0000-0009-000000000b6a', false
  )$$,
  '23505', 'the client_message_id is already used by another message',
  'Q2 with the client id of Q1''s answer is refused'
);
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000b61', 'Yes.', '00000000-0000-0000-0009-000000000b6a', false
  ),
  (select result from q1_answer),
  'Q1 again with the same client id still returns the first result'
);
select tests.clear_authentication();
select results_eq(
  $$select status, answered_at from public.unanswered_question
    where id = '00000000-0000-0000-0008-000000000b62'$$,
  $$values ('open'::text, null::timestamptz)$$,
  'the refused reuse leaves Q2 open'
);
select is_empty(
  $$select id from public.message
    where reply_to_message_id = '00000000-0000-0000-0005-000000000b62' and role = 'host'$$,
  'no host message replies to Q2''s guest message'
);
select results_eq(
  $$select reply_to_message_id from public.message
    where client_message_id = '00000000-0000-0000-0009-000000000b6a'$$,
  $$values ('00000000-0000-0000-0005-000000000b61'::uuid)$$,
  'exactly one message carries client id X and it replies to Q1''s guest message'
);

-- Item 1: an id held by a guest message is not a host answer -----------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000b62', 'No.', '00000000-0000-0000-0009-000000000b6f', false
  )$$,
  '23505', 'the client_message_id is already used by another message',
  'Q2 with the client id of a guest message is refused'
);
select tests.clear_authentication();
select is(
  (select status from public.unanswered_question where id = '00000000-0000-0000-0008-000000000b62'),
  'open',
  'the refused guest client id leaves Q2 open'
);
select is_empty(
  $$select id from public.message
    where client_message_id = '00000000-0000-0000-0009-000000000b6f' and role = 'host'$$,
  'no host message carries the guest message''s client id'
);
select is_empty(
  $$select id from public.kb_document
    where source_unanswered_question_id = '00000000-0000-0000-0008-000000000b62'$$,
  'the refusals save no FAQ'
);

-- A fresh id still answers Q2: the refusals left no lock or partial state ----------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000b62', 'No.', '00000000-0000-0000-0009-000000000b6b', false
  ) ->> 'status',
  'answered',
  'Q2 with a fresh client id is answered'
);
select tests.clear_authentication();
select is(
  (select status from public.unanswered_question where id = '00000000-0000-0000-0008-000000000b62'),
  'answered',
  'Q2 is answered'
);
select results_eq(
  $$select reply_to_message_id, role from public.message
    where client_message_id = '00000000-0000-0000-0009-000000000b6b'$$,
  $$values ('00000000-0000-0000-0005-000000000b62'::uuid, 'host'::text)$$,
  'the fresh client id is a host message replying to Q2''s guest message'
);
select is(
  (select count(*)::int from public.message
    where reply_to_message_id = '00000000-0000-0000-0005-000000000b62' and role = 'host'),
  1,
  'exactly one host message replies to Q2''s guest message'
);

select * from finish();
rollback;
