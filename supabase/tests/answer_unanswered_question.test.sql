-- public.answer_unanswered_question (issue #51, D3, D9): a member answers once in one transaction;
-- a double submit returns the first result, a teammate who lost gets already_answered, and any
-- error rolls the whole call back.
begin;
select plan(29);
select tests.seed_two_tenants();

-- More open questions in conversation A, each on its own guest message.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values
  ('00000000-0000-0000-0005-000000000a71', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a sauna?',
    '00000000-0000-0000-0007-000000000a71'),
  ('00000000-0000-0000-0005-000000000a72', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Can I bring a dog?',
    '00000000-0000-0000-0007-000000000a72'),
  ('00000000-0000-0000-0005-000000000a73', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a lift?',
    '00000000-0000-0000-0007-000000000a73');
insert into public.unanswered_question (id, tenant_id, conversation_id, message_id, question)
values
  ('00000000-0000-0000-0008-000000000a71', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000a71',
    'Is there a sauna?'),
  ('00000000-0000-0000-0008-000000000a72', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000a72',
    'Are dogs allowed?'),
  ('00000000-0000-0000-0008-000000000a73', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000a73',
    'Is there a lift?');

-- Owner A answers question A and saves it as an FAQ ----------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
create temp table first_answer on commit drop as
  select public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', 'Yes, a crib is in the closet.',
    '00000000-0000-0000-0009-00000000000a', true, 'Is there a crib?', 'Yes, in the closet.'
  ) as result;

select is(
  (select result ->> 'status' from first_answer), 'answered', 'the answer is accepted'
);
select results_eq(
  $$select status, answered_by from public.unanswered_question
    where id = '00000000-0000-0000-0008-00000000000a'$$,
  $$values ('answered'::text, '00000000-0000-0000-0000-0000000000a1'::uuid)$$,
  'the question is answered by owner A'
);
select results_eq(
  $$select id, role, reply_to_message_id, content from public.message
    where client_message_id = '00000000-0000-0000-0009-00000000000a'$$,
  $$select (result ->> 'message_id')::uuid, 'host'::text,
      '00000000-0000-0000-0005-00000000000a'::uuid, 'Yes, a crib is in the closet.'::text
    from first_answer$$,
  'one host message replies to guest message A with the answer'
);
select results_eq(
  $$select id, kind, property_id, property_unit_id, title, body, content_hash
    from public.kb_document
    where source_unanswered_question_id = '00000000-0000-0000-0008-00000000000a'$$,
  $$select (result ->> 'kb_document_id')::uuid, 'faq'::text,
      '00000000-0000-0000-0001-00000000000a'::uuid, null::uuid, 'Is there a crib?'::text,
      'Yes, in the closet.'::text, result ->> 'kb_content_hash'
    from first_answer$$,
  'one whole-property FAQ holds the given title and body'
);
select isnt(
  (select result ->> 'kb_content_hash' from first_answer), null,
  'the FAQ content hash is returned for the kb/changed event'
);

-- Double submit: same client_message_id.
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', 'Yes, a crib is in the closet.',
    '00000000-0000-0000-0009-00000000000a', true, 'Is there a crib?', 'Yes, in the closet.'
  ),
  (select result from first_answer),
  'a double submit returns the first result'
);

-- Staff A loses the race with another client id.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', 'Also yes.', '00000000-0000-0000-0009-0000000000a2',
    true
  ),
  '{"status": "already_answered"}'::jsonb,
  'a teammate answering after that gets already_answered'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.message
    where reply_to_message_id = '00000000-0000-0000-0005-00000000000a' and role = 'host'),
  1,
  'exactly one host message answers guest message A'
);
select is(
  (select count(*)::int from public.kb_document
    where source_unanswered_question_id = '00000000-0000-0000-0008-00000000000a'),
  1,
  'exactly one FAQ comes from question A'
);
select is(
  (select answered_by from public.unanswered_question
    where id = '00000000-0000-0000-0008-00000000000a'),
  '00000000-0000-0000-0000-0000000000a1'::uuid,
  'the loser never changes who answered'
);

-- Without saving to the knowledge base --------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a71', 'No sauna, sorry.',
    '00000000-0000-0000-0009-000000000a71', false
  ) - 'message_id',
  '{"status": "answered", "kb_document_id": null, "kb_content_hash": null, "kb_updated_at": null}'::jsonb,
  'an answer without save returns no FAQ'
);
select tests.clear_authentication();
select is(
  (select count(*)::int from public.message
    where reply_to_message_id = '00000000-0000-0000-0005-000000000a71' and role = 'host'),
  1,
  'the answer without save is a host message'
);
select is(
  (select count(*)::int from public.kb_document
    where source_unanswered_question_id = '00000000-0000-0000-0008-000000000a71'),
  0,
  'an answer without save creates no FAQ'
);

-- FAQ scope ----------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a72', 'Small dogs only.',
    '00000000-0000-0000-0009-000000000a72', true, null, null,
    '00000000-0000-0000-0002-00000000000b'
  )$$,
  '22023', 'the FAQ unit must be the conversation''s unit',
  'an FAQ for another unit is refused'
);
select tests.clear_authentication();
select results_eq(
  $$select status, answered_by from public.unanswered_question
    where id = '00000000-0000-0000-0008-000000000a72'$$,
  $$values ('open'::text, null::uuid)$$,
  'a refused FAQ leaves the question open'
);
select is_empty(
  $$select id from public.message where client_message_id = '00000000-0000-0000-0009-000000000a72'$$,
  'a refused FAQ leaves no host message'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a72', 'Small dogs only.',
    '00000000-0000-0000-0009-000000000a72', true, null, null,
    '00000000-0000-0000-0002-00000000000a'
  ) ->> 'status',
  'answered',
  'an FAQ for the conversation''s unit is accepted'
);
select tests.clear_authentication();
select results_eq(
  $$select property_unit_id, title, body from public.kb_document
    where source_unanswered_question_id = '00000000-0000-0000-0008-000000000a72'$$,
  $$values ('00000000-0000-0000-0002-00000000000a'::uuid, 'Are dogs allowed?'::text,
    'Small dogs only.'::text)$$,
  'without FAQ fields the title is the question and the body the answer'
);

-- An invalid FAQ rolls the whole call back ----------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  format(
    $$select public.answer_unanswered_question(
      '00000000-0000-0000-0008-000000000a73', 'No lift.',
      '00000000-0000-0000-0009-000000000a73', true, %L)$$,
    repeat('t', 201)
  ),
  '23514', null,
  'an FAQ title over 200 characters is refused'
);
select tests.clear_authentication();
select results_eq(
  $$select status from public.unanswered_question
    where id = '00000000-0000-0000-0008-000000000a73'$$,
  $$values ('open'::text)$$,
  'a refused FAQ title leaves the question open'
);
select is_empty(
  $$select id from public.message where client_message_id = '00000000-0000-0000-0009-000000000a73'$$,
  'a refused FAQ title leaves no host message'
);

-- A dismissed question -----------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
update public.unanswered_question set status = 'dismissed'
  where id = '00000000-0000-0000-0008-000000000a73';
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a73', 'No lift.', '00000000-0000-0000-0009-000000000a74',
    true
  ),
  '{"status": "already_answered"}'::jsonb,
  'a dismissed question cannot be answered'
);
select tests.clear_authentication();
select is_empty(
  $$select id from public.message where client_message_id = '00000000-0000-0000-0009-000000000a74'$$,
  'answering a dismissed question sends no message'
);

-- Callers outside tenant A -------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok(
  $$select public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a73', 'Sneaky.', '00000000-0000-0000-0009-0000000000b1',
    false
  )$$,
  '42501', 'question not found',
  'owner B cannot answer a question of tenant A'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a73', 'Sneaky.', '00000000-0000-0000-0009-0000000000d1',
    false
  )$$,
  '42501', 'question not found',
  'guest X cannot answer a question in their own thread'
);
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  $$select public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a73', 'Sneaky.', '00000000-0000-0000-0009-0000000000ee',
    false
  )$$,
  '42501', 'answer_unanswered_question requires a logged-in user',
  'the agent cannot answer as the host'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a73', 'Sneaky.', '00000000-0000-0000-0009-0000000000ff',
    false
  )$$,
  '42501', null,
  'anon cannot execute answer_unanswered_question'
);
select tests.clear_authentication();
select is(
  (select count(*)::int from public.message
    where client_message_id in (
      '00000000-0000-0000-0009-0000000000b1', '00000000-0000-0000-0009-0000000000d1',
      '00000000-0000-0000-0009-0000000000ee', '00000000-0000-0000-0009-0000000000ff'
    )),
  0,
  'no outsider left a message'
);
select is(
  (select status from public.unanswered_question
    where id = '00000000-0000-0000-0008-00000000000b'),
  'open',
  'question B is untouched'
);

select * from finish();
rollback;
