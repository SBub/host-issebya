-- answer_unanswered_question and the status trigger after the M2.1 review (issue #58, D3, D9):
-- a repeat client_message_id returns the first result, the answer is 1 to 4000 characters, the
-- FAQ title fallback fits 200 characters, and no member marks a question answered without a host
-- reply. The lock-wait double submit needs two sessions; escalate.integration.test.ts covers it.
begin;
select plan(26);
select tests.seed_two_tenants();

-- More open questions in conversation A, each on its own guest message.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values
  ('00000000-0000-0000-0005-000000000a81', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a sauna?',
    '00000000-0000-0000-0007-000000000a81'),
  ('00000000-0000-0000-0005-000000000a82', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'A very long question.',
    '00000000-0000-0000-0007-000000000a82'),
  ('00000000-0000-0000-0005-000000000a83', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a lift?',
    '00000000-0000-0000-0007-000000000a83'),
  ('00000000-0000-0000-0005-000000000a84', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there parking?',
    '00000000-0000-0000-0007-000000000a84');
insert into public.unanswered_question (id, tenant_id, conversation_id, message_id, question)
values
  ('00000000-0000-0000-0008-000000000a81', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000a81',
    'Is there a sauna?'),
  ('00000000-0000-0000-0008-000000000a82', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000a82',
    repeat('q', 1000)),
  ('00000000-0000-0000-0008-000000000a83', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000a83',
    'Is there a lift?'),
  ('00000000-0000-0000-0008-000000000a84', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000a84',
    'Is there parking?');

-- The answer check ---------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', '', '00000000-0000-0000-0009-000000000a01', false
  )$$,
  '22023', 'the answer must be 1 to 4000 characters',
  'an empty answer is refused'
);
select throws_ok(
  $$select public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', '   ', '00000000-0000-0000-0009-000000000a02', false
  )$$,
  '22023', 'the answer must be 1 to 4000 characters',
  'a blank answer is refused'
);
select throws_ok(
  format(
    $$select public.answer_unanswered_question(
      '00000000-0000-0000-0008-00000000000a', %L, '00000000-0000-0000-0009-000000000a03', false
    )$$,
    repeat('a', 4001)
  ),
  '22023', 'the answer must be 1 to 4000 characters',
  'an answer over 4000 characters is refused'
);
select tests.clear_authentication();
select is(
  (select status from public.unanswered_question
    where id = '00000000-0000-0000-0008-00000000000a'),
  'open',
  'a refused answer leaves the question open'
);
select is_empty(
  $$select id from public.message
    where reply_to_message_id = '00000000-0000-0000-0005-00000000000a' and role = 'host'$$,
  'a refused answer leaves no host message'
);

-- Double submit with the same client_message_id ------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
create temp table first_answer on commit drop as
  select public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', repeat('a', 4000),
    '00000000-0000-0000-0009-000000000a10', false
  ) as result;
select is(
  (select result ->> 'status' from first_answer), 'answered',
  'an answer of exactly 4000 characters is accepted'
);
select tests.clear_authentication();
create temp table first_closed on commit drop as
  select answered_at from public.unanswered_question
  where id = '00000000-0000-0000-0008-00000000000a';

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', repeat('a', 4000),
    '00000000-0000-0000-0009-000000000a10', false
  ),
  (select result from first_answer),
  'the same client_message_id returns the first result'
);
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', 'Something else.',
    '00000000-0000-0000-0009-000000000a11', false
  ),
  '{"status": "already_answered"}'::jsonb,
  'another client_message_id after the answer returns already_answered'
);
select tests.clear_authentication();
select is(
  (select count(*)::int from public.message
    where client_message_id = '00000000-0000-0000-0009-000000000a10'),
  1,
  'exactly one host message carries the client_message_id'
);
select is_empty(
  $$select id from public.message where client_message_id = '00000000-0000-0000-0009-000000000a11'$$,
  'already_answered inserts no message'
);
select is(
  (select count(*)::int from public.message
    where reply_to_message_id = '00000000-0000-0000-0005-00000000000a' and role = 'host'),
  1,
  'exactly one host message replies to guest message A'
);
select results_eq(
  $$select status, answered_at from public.unanswered_question
    where id = '00000000-0000-0000-0008-00000000000a'$$,
  $$select 'answered'::text, answered_at from first_closed$$,
  'the repeat changes neither the status nor answered_at'
);

-- The FAQ title fallback ---------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a82', 'Yes.', '00000000-0000-0000-0009-000000000a82', true
  ) ->> 'status',
  'answered',
  'an FAQ without a title for a 1000-character question is saved'
);
select tests.clear_authentication();
select results_eq(
  $$select char_length(title), title, body from public.kb_document
    where source_unanswered_question_id = '00000000-0000-0000-0008-000000000a82'$$,
  $$values (200, repeat('q', 200), 'Yes.'::text)$$,
  'the fallback title is the question cut to 200 characters'
);

-- No answered without a host reply -----------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$update public.unanswered_question set status = 'answered'
    where id = '00000000-0000-0000-0008-000000000a81'$$,
  '23514', 'a question is answered by a host message; use answer_unanswered_question',
  'owner A cannot mark a question answered without a reply'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select throws_ok(
  $$update public.unanswered_question set status = 'answered'
    where id = '00000000-0000-0000-0008-000000000a81'$$,
  '23514', 'a question is answered by a host message; use answer_unanswered_question',
  'staff A cannot mark a question answered without a reply'
);
select tests.clear_authentication();
select results_eq(
  $$select status, answered_by, answered_at from public.unanswered_question
    where id = '00000000-0000-0000-0008-000000000a81'$$,
  $$values ('open'::text, null::uuid, null::timestamptz)$$,
  'the refused update leaves the question open'
);

-- A reply to another guest message does not count.
insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
values (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'host',
  'About the lift: no.', '00000000-0000-0000-0005-000000000a83'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$update public.unanswered_question set status = 'answered'
    where id = '00000000-0000-0000-0008-000000000a81'$$,
  '23514', 'a question is answered by a host message; use answer_unanswered_question',
  'a host reply to another guest message does not close this question'
);

-- Dismiss is still a direct update.
select isnt_empty(
  $$update public.unanswered_question set status = 'dismissed'
    where id = '00000000-0000-0000-0008-000000000a81' and status = 'open' returning id$$,
  'owner A still dismisses an open question'
);
select tests.clear_authentication();
select results_eq(
  $$select status, answered_by, answered_at is not null from public.unanswered_question
    where id = '00000000-0000-0000-0008-000000000a81'$$,
  $$values ('dismissed'::text, '00000000-0000-0000-0000-0000000000a1'::uuid, true)$$,
  'the dismiss records owner A'
);

-- The answer function still closes a question ------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
create temp table parking_answer on commit drop as
  select public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a84', '  Free parking behind the house.  ',
    '00000000-0000-0000-0009-000000000a84', false
  ) as result;
select is(
  (select result ->> 'status' from parking_answer), 'answered',
  'staff A answers another open question'
);
select tests.clear_authentication();
select results_eq(
  $$select status, answered_by from public.unanswered_question
    where id = '00000000-0000-0000-0008-000000000a84'$$,
  $$values ('answered'::text, '00000000-0000-0000-0000-0000000000a2'::uuid)$$,
  'the question is answered by staff A'
);
select results_eq(
  $$select id, role, reply_to_message_id, content from public.message
    where client_message_id = '00000000-0000-0000-0009-000000000a84'$$,
  $$select (result ->> 'message_id')::uuid, 'host'::text,
      '00000000-0000-0000-0005-000000000a84'::uuid, 'Free parking behind the house.'::text
    from parking_answer$$,
  'one trimmed host message replies to the guest message'
);
select is(
  (select count(*)::int from public.outbox
    where dedupe_key = 'guest-notify-' || (select result ->> 'message_id' from parking_answer)),
  1,
  'the host message still writes one guest notification'
);

-- Outsiders are still refused.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok(
  $$select public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000a83', 'Sneaky.', '00000000-0000-0000-0009-0000000000b1',
    false
  )$$,
  '42501', 'question not found',
  'owner B cannot answer a question of tenant A'
);
select is_empty(
  $$update public.unanswered_question set status = 'answered'
    where id = '00000000-0000-0000-0008-000000000a83' returning id$$,
  'owner B cannot close a question of tenant A'
);

select * from finish();
rollback;
