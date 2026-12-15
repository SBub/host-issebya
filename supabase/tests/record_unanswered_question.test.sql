-- public.record_unanswered_question (issue #51, D3, D9): the agent records at most one question per
-- guest message of its own conversation; a repeat returns the stored row unchanged.
begin;
select plan(11);
select tests.seed_two_tenants();

insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values (
  '00000000-0000-0000-0005-000000000a61', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a', 'guest', 'Can I check in at 6 in the morning?',
  '00000000-0000-0000-0007-000000000a61'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select tenant_id, conversation_id, message_id, question, status
    from public.record_unanswered_question(
      '00000000-0000-0000-0005-000000000a61', '  Can the guest check in at 6:00?  '
    )$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid,
    '00000000-0000-0000-0004-00000000000a'::uuid, '00000000-0000-0000-0005-000000000a61'::uuid,
    'Can the guest check in at 6:00?'::text, 'open'::text)$$,
  'the first call records an open, trimmed question in tenant A and conversation A'
);
select is(
  (select id from public.record_unanswered_question(
    '00000000-0000-0000-0005-000000000a61', 'A different wording'
  )),
  (select id from public.unanswered_question
    where message_id = '00000000-0000-0000-0005-000000000a61'),
  'a second call returns the stored row'
);
select is(
  (select question from public.record_unanswered_question(
    '00000000-0000-0000-0005-000000000a61', 'A third wording'
  )),
  'Can the guest check in at 6:00?',
  'a repeat never changes the stored question'
);
select throws_ok(
  $$select public.record_unanswered_question('00000000-0000-0000-0005-00000000000b', 'Bike?')$$,
  '42501', 'message not found',
  'a guest message of another conversation is not found'
);
select throws_ok(
  $$select public.record_unanswered_question('00000000-0000-0000-0005-0000000000aa', 'Echo?')$$,
  '42501', 'message not found',
  'an assistant message is not found'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$select public.record_unanswered_question('00000000-0000-0000-0005-000000000a61', 'Early?')$$,
  '42501', 'record_unanswered_question requires an agent token',
  'a tenant-only agent token cannot record a question'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.record_unanswered_question('00000000-0000-0000-0005-000000000a61', 'Early?')$$,
  '42501', 'record_unanswered_question requires an agent token',
  'guest X cannot record a question'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.record_unanswered_question('00000000-0000-0000-0005-000000000a61', 'Early?')$$,
  '42501', 'record_unanswered_question requires an agent token',
  'owner A cannot record a question'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select public.record_unanswered_question('00000000-0000-0000-0005-000000000a61', 'Early?')$$,
  '42501', null,
  'anon cannot execute record_unanswered_question'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.unanswered_question
    where message_id = '00000000-0000-0000-0005-000000000a61'),
  1,
  'exactly one question exists for the guest message'
);
select is(
  (select count(*)::int from public.unanswered_question
    where message_id = '00000000-0000-0000-0005-00000000000b'),
  1,
  'conversation B keeps only its seeded question'
);

select * from finish();
rollback;
