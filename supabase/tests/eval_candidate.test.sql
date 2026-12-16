-- public.eval_candidate (issue #93, D10): a host answer to an escalated question of a consenting
-- tenant stores one redacted candidate case (UNIQUE unanswered_question_id, also under a repeated
-- answer and insert); no candidate without consent or for a dismissed question; members read
-- their tenant's candidates, nobody else reads or writes them; members cannot set the consent.
begin;
select plan(20);
select tests.seed_two_tenants();

-- Two more questions of conversation A, with contact details to redact.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values
  ('00000000-0000-0000-0005-000000000e01', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest',
    'Call me on +351 912 345 678 or mail guest@example.com, we arrive 2026-12-16 at 15:00',
    '00000000-0000-0000-0007-000000000e01'),
  ('00000000-0000-0000-0005-000000000e02', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', 'guest', 'Is there a sauna?',
    '00000000-0000-0000-0007-000000000e02');

insert into public.unanswered_question (id, tenant_id, conversation_id, message_id, question)
values
  ('00000000-0000-0000-0008-000000000e01', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000e01',
    'Guest guest@example.com asks about a late check-in'),
  ('00000000-0000-0000-0008-000000000e02', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-000000000e02',
    'Is there a sauna?');

-- Catalog ------------------------------------------------------------------------------------
select has_table('public', 'eval_candidate', 'table eval_candidate exists');
select is(
  (select eval_consent from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  false,
  'eval_consent defaults to false'
);

-- Consent off: no candidate ------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-00000000000a', 'Yes, there is a crib.',
    '00000000-0000-0000-0009-000000000e00', false
  ) ->> 'status',
  'answered',
  'owner A answers a question while the tenant has not consented'
);
select tests.clear_authentication();
select is_empty(
  $$select id from public.eval_candidate$$,
  'without consent the answer stores no candidate'
);

-- Consent on: one redacted candidate ---------------------------------------------------------
update public.tenant set eval_consent = true where id = '00000000-0000-0000-0000-00000000000a';

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000e01', 'Sure, the code is 4821, call +351 912 345 678.',
    '00000000-0000-0000-0009-000000000e01', false
  ) ->> 'status',
  'answered',
  'owner A answers a question of the consenting tenant'
);
select tests.clear_authentication();
select results_eq(
  $$select question, guest_message, answer, property_unit_id from public.eval_candidate$$,
  $$values (
    'Guest [email] asks about a late check-in',
    'Call me on [phone] or mail [email], we arrive 2026-12-16 at 15:00',
    'Sure, the code is 4821, call [phone].',
    '00000000-0000-0000-0002-00000000000a'::uuid
  )$$,
  'the candidate holds the redacted question, guest message and answer and the unit'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.answer_unanswered_question(
    '00000000-0000-0000-0008-000000000e01', 'Sure, the code is 4821, call +351 912 345 678.',
    '00000000-0000-0000-0009-000000000e01', false
  ) ->> 'status',
  'answered',
  'a repeated answer with the same client_message_id returns the first result'
);
select tests.clear_authentication();
insert into public.eval_candidate (
  tenant_id, unanswered_question_id, question, guest_message, answer
) values (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0008-000000000e01', 'q', 'g', 'a'
) on conflict (unanswered_question_id) do nothing;
select is(
  (select count(*)::integer from public.eval_candidate
    where unanswered_question_id = '00000000-0000-0000-0008-000000000e01'),
  1,
  'a repeated answer and a repeated insert keep one candidate'
);
select throws_ok(
  $$insert into public.eval_candidate (tenant_id, unanswered_question_id, question,
      guest_message, answer)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0008-000000000e01',
      'q', 'g', 'a')$$,
  '23505', null,
  'a second candidate for the same question is refused'
);

-- A dismissed question -------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
update public.unanswered_question set status = 'dismissed'
  where id = '00000000-0000-0000-0008-000000000e02';
select tests.clear_authentication();
select is_empty(
  $$select id from public.eval_candidate
    where unanswered_question_id = '00000000-0000-0000-0008-000000000e02'$$,
  'a dismissed question stores no candidate'
);

-- Reads ----------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select unanswered_question_id from public.eval_candidate$$,
  array['00000000-0000-0000-0008-000000000e01'::uuid],
  'owner A reads the candidate of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty($$select id from public.eval_candidate$$, 'owner B reads nothing of tenant A');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty($$select id from public.eval_candidate$$, 'guest X reads no candidates');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.eval_candidate$$, 'a stranger reads no candidates');

select tests.authenticate_as_anon();
select throws_ok(
  $$select id from public.eval_candidate$$,
  '42501', null,
  'anon cannot read eval_candidate'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is_empty($$select id from public.eval_candidate$$, 'the conversation agent reads nothing');

-- Writes and consent by members ---------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.eval_candidate (tenant_id, unanswered_question_id, question,
      guest_message, answer)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0008-000000000e02',
      'q', 'g', 'a')$$,
  '42501', null,
  'owner A cannot insert a candidate'
);
select throws_ok(
  $$delete from public.eval_candidate$$,
  '42501', null,
  'owner A cannot delete a candidate'
);
select throws_ok(
  $$update public.tenant set eval_consent = false
    where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null,
  'owner A cannot change eval_consent'
);

-- Tenant id ------------------------------------------------------------------------------------
select tests.clear_authentication();
select throws_ok(
  $$update public.eval_candidate set tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  '42501', null,
  'the tenant_id of a candidate cannot change'
);

select * from finish();
rollback;
