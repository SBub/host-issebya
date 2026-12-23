-- Isolation for public.unanswered_question (issue #51, D2, D9): members read and close their
-- tenant's questions, the conversation agent token inserts for a guest message of its own
-- conversation only, guests and anon read nothing, only the status changes and the trigger sets
-- who closed it. Also the deferred kb_document foreign key and the Realtime publication.
begin;
select plan(35);
select tests.seed_two_tenants();

-- A second guest message in conversation A, for inserts and updates below.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values (
  '00000000-0000-0000-0005-000000000a51', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a sauna?',
  '00000000-0000-0000-0007-000000000a51'
);

-- Catalog ------------------------------------------------------------------------------------
select has_table('public', 'unanswered_question', 'table unanswered_question exists');
select columns_are(
  'public', 'unanswered_question',
  array[
    'id', 'tenant_id', 'conversation_id', 'message_id', 'question', 'status', 'answered_by',
    'answered_at', 'created_at', 'direct', 'last_direct_message_at'
  ],
  'unanswered_question has exactly the planned columns'
);
select ok(
  (select relrowsecurity from pg_catalog.pg_class
    where oid = 'public.unanswered_question'::regclass),
  'RLS is enabled on unanswered_question'
);
select policies_are(
  'public', 'unanswered_question',
  array[
    'unanswered_question_select_member', 'unanswered_question_update_member',
    'unanswered_question_select_agent', 'unanswered_question_insert_agent'
  ],
  'unanswered_question has the member and agent policies only'
);
select has_index(
  'public', 'unanswered_question', 'unanswered_question_tenant_id_status_created_at_idx',
  array['tenant_id', 'status', 'created_at'],
  'the inbox index exists'
);
select ok(
  exists (
    select 1 from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename = 'unanswered_question'
  ),
  'unanswered_question is in the supabase_realtime publication'
);
select ok(
  exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'kb_document_source_unanswered_question_fkey'
      and conrelid = 'public.kb_document'::regclass
      and confrelid = 'public.unanswered_question'::regclass
  ),
  'kb_document_source_unanswered_question_fkey exists'
);

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty($$select id from public.unanswered_question$$, 'guest X reads no question');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is_empty($$select id from public.unanswered_question$$, 'guest Y reads no question');
select tests.authenticate_as_anon();
select is_empty($$select id from public.unanswered_question$$, 'anon reads no question');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.unanswered_question$$, 'the stranger reads no question');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select id from public.unanswered_question$$,
  array['00000000-0000-0000-0008-00000000000a'::uuid],
  'owner A reads only the question of tenant A'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select id from public.unanswered_question$$,
  array['00000000-0000-0000-0008-00000000000a'::uuid],
  'staff A reads only the question of tenant A'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select results_eq(
  $$select id from public.unanswered_question$$,
  array['00000000-0000-0000-0008-00000000000b'::uuid],
  'owner B reads only the question of tenant B'
);
select is_empty(
  $$update public.unanswered_question set status = 'dismissed'
    where id = '00000000-0000-0000-0008-00000000000a' returning id$$,
  'owner B closing the question of tenant A changes no row'
);

-- Inserts ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-000000000a51', 'Sauna?')$$,
  '42501', null,
  'a member cannot insert a question'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  $$insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b',
      '00000000-0000-0000-0005-00000000000b', 'Bike?')$$,
  '42501', null,
  'the agent of conversation A cannot insert for conversation B'
);
select throws_ok(
  $$insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-000000000a51', 'Sauna?')$$,
  '42501', null,
  'the agent of conversation A cannot label a question with tenant B'
);
select throws_ok(
  $$insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-0000000000aa', 'Echo?')$$,
  '23514', 'an escalation must point at a guest message',
  'an escalation of an assistant message is refused'
);
select throws_ok(
  $$insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-000000000a51', '   ')$$,
  '23514', null,
  'a blank question is refused'
);
select throws_ok(
  $$insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-000000000a51', repeat('x', 1001))$$,
  '23514', null,
  'a question over 1000 characters is refused'
);
select lives_ok(
  $$insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-000000000a51', 'Is there a sauna?')$$,
  'the agent of conversation A escalates a guest message of conversation A'
);
select results_eq(
  $$select message_id from public.unanswered_question order by message_id$$,
  array['00000000-0000-0000-0005-00000000000a'::uuid, '00000000-0000-0000-0005-000000000a51'::uuid],
  'the agent of conversation A reads the questions of conversation A'
);
select throws_ok(
  $$insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-000000000a51', 'Again?')$$,
  '23505', null,
  'a second question for the same guest message hits the UNIQUE message_id'
);

-- Updates ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$update public.unanswered_question set question = 'Changed'
    where message_id = '00000000-0000-0000-0005-000000000a51'$$,
  '42501', null,
  'a member cannot change the question'
);
select throws_ok(
  $$update public.unanswered_question set message_id = '00000000-0000-0000-0005-00000000000a'
    where message_id = '00000000-0000-0000-0005-000000000a51'$$,
  '42501', null,
  'a member cannot re-point the question at another message'
);
select throws_ok(
  $$update public.unanswered_question set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where message_id = '00000000-0000-0000-0005-000000000a51'$$,
  '42501', null,
  'a member cannot move the question to another tenant'
);
select throws_ok(
  $$update public.unanswered_question set answered_by = '00000000-0000-0000-0000-0000000000a2'
    where message_id = '00000000-0000-0000-0005-000000000a51'$$,
  '42501', null,
  'a member cannot choose answered_by'
);
select isnt_empty(
  $$update public.unanswered_question set status = 'dismissed'
    where message_id = '00000000-0000-0000-0005-000000000a51' returning id$$,
  'owner A dismisses an open question'
);
select results_eq(
  $$select answered_by, answered_at is not null from public.unanswered_question
    where message_id = '00000000-0000-0000-0005-000000000a51'$$,
  $$values ('00000000-0000-0000-0000-0000000000a1'::uuid, true)$$,
  'a dismiss records who closed the question and when'
);
select throws_ok(
  $$update public.unanswered_question set status = 'open'
    where message_id = '00000000-0000-0000-0005-000000000a51'$$,
  '23514', 'the question is already closed',
  'a closed question never reopens'
);
select throws_ok(
  $$update public.unanswered_question set status = 'answered'
    where message_id = '00000000-0000-0000-0005-000000000a51'$$,
  '23514', 'the question is already closed',
  'a dismissed question cannot be marked answered'
);

-- The kb_document foreign key ----------------------------------------------------------------
select tests.clear_authentication();
insert into public.kb_document (
  id, tenant_id, property_id, kind, title, body, source_unanswered_question_id
) values (
  '00000000-0000-0000-0006-000000000a51', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'faq', 'Sauna', 'No sauna, sorry.',
  (select id from public.unanswered_question
    where message_id = '00000000-0000-0000-0005-000000000a51')
);
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, kind, title, body,
      source_unanswered_question_id)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b', 'faq',
      'Sneaky', 'Points at tenant A.', '00000000-0000-0000-0008-00000000000a')$$,
  '23503', null,
  'an FAQ cannot point at another tenant''s question'
);
delete from public.unanswered_question where message_id = '00000000-0000-0000-0005-000000000a51';
select results_eq(
  $$select tenant_id, source_unanswered_question_id from public.kb_document
    where id = '00000000-0000-0000-0006-000000000a51'$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, null::uuid)$$,
  'deleting a question keeps the FAQ and its tenant and nulls only its source'
);

-- Rows go with their conversation.
delete from public.conversation where id = '00000000-0000-0000-0004-00000000000a';
select is_empty(
  $$select id from public.unanswered_question where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  'deleting the conversation deletes its questions'
);

select * from finish();
rollback;
