-- answer_unanswered_question stores the FAQ's secret box (issue #167, D3, D9): a unit's code
-- answered from the inbox is saved ticked when the host asks, the client id idempotency is kept,
-- a call without faq_secret stores false, and only the eight-argument function is left.
begin;
select plan(8);
select tests.seed_two_tenants();

-- Conversation A (unit A): guest messages G1, G2 with open questions Q1, Q2.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values
  ('00000000-0000-0000-0005-000000000c71', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'What is the key box code?',
    '00000000-0000-0000-0007-000000000c71'),
  ('00000000-0000-0000-0005-000000000c72', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a pool?',
    '00000000-0000-0000-0007-000000000c72');
insert into public.unanswered_question (id, tenant_id, conversation_id, message_id, question)
values
  ('00000000-0000-0000-0008-000000000c71', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000c71',
    'What is the key box code?'),
  ('00000000-0000-0000-0008-000000000c72', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000c72',
    'Is there a pool?');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

create temp table q1_answer on commit drop as
  select public.answer_unanswered_question(
    question_id => '00000000-0000-0000-0008-000000000c71',
    answer => 'Key box code 6047',
    client_message_id => '00000000-0000-0000-0009-000000000c7a',
    save_to_kb => true,
    faq_unit_id => '00000000-0000-0000-0002-00000000000a',
    faq_secret => true
  ) as result;

select is(
  (select result ->> 'status' from q1_answer), 'answered',
  'Q1 is answered with faq_secret'
);
select results_eq(
  $$select secret, property_unit_id from public.kb_document
    where source_unanswered_question_id = '00000000-0000-0000-0008-000000000c71'$$,
  $$values (true, '00000000-0000-0000-0002-00000000000a'::uuid)$$,
  'the FAQ is ticked and scoped to unit A'
);
select is(
  public.answer_unanswered_question(
    question_id => '00000000-0000-0000-0008-000000000c71',
    answer => 'Key box code 6047',
    client_message_id => '00000000-0000-0000-0009-000000000c7a',
    save_to_kb => true,
    faq_unit_id => '00000000-0000-0000-0002-00000000000a',
    faq_secret => true
  ) ->> 'kb_document_id',
  (select result ->> 'kb_document_id' from q1_answer),
  'the same call again returns the same kb_document'
);
select is(
  (select count(*)::int from public.kb_document
    where source_unanswered_question_id = '00000000-0000-0000-0008-000000000c71'),
  1,
  'exactly one FAQ is saved for Q1'
);

select public.answer_unanswered_question(
  '00000000-0000-0000-0008-000000000c72', 'Yes, there is a pool.',
  '00000000-0000-0000-0009-000000000c7b', true, null, null,
  '00000000-0000-0000-0002-00000000000a'
);
select is(
  (select secret from public.kb_document
    where source_unanswered_question_id = '00000000-0000-0000-0008-000000000c72'),
  false,
  'a call without faq_secret stores secret = false'
);

select tests.clear_authentication();

select is(
  to_regprocedure('public.answer_unanswered_question(uuid,text,uuid,boolean,text,text,uuid)'),
  null,
  'the seven-argument overload is gone'
);
select ok(
  has_function_privilege(
    'authenticated',
    'public.answer_unanswered_question(uuid,text,uuid,boolean,text,text,uuid,boolean)',
    'execute'
  ),
  'authenticated may execute the function'
);
select ok(
  not has_function_privilege(
    'anon',
    'public.answer_unanswered_question(uuid,text,uuid,boolean,text,text,uuid,boolean)',
    'execute'
  ),
  'anon may not execute the function'
);

select * from finish();
rollback;
