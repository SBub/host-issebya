-- Isolation for public.eval_score (issue #93, D10): members read their tenant's verdicts, guests,
-- strangers, anon and the agent read nothing, only the service role writes, one verdict per
-- (reply, judge, judge version) under a repeated insert, only for an assistant reply of the same
-- tenant, and llm_call takes the eval_judge purpose.
begin;
select plan(25);
select tests.seed_two_tenants();

insert into public.eval_score (
  tenant_id, conversation_id, message_id, judge, judge_version, verdict, reason, model
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0005-0000000000aa', 'groundedness', 'v1', 'pass', '', 'judge-model'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b',
    '00000000-0000-0000-0005-0000000000bb', 'groundedness', 'v1', 'fail', 'Invented a code.',
    'judge-model');

-- Catalog ------------------------------------------------------------------------------------
select has_table('public', 'eval_score', 'table eval_score exists');
select policies_are(
  'public', 'eval_score', array['eval_score_select_member'],
  'eval_score has the member select policy only'
);
select has_index(
  'public', 'eval_score', 'eval_score_judge_judge_version_idx',
  'eval_score has the index for the per-judge check of the current judge versions'
);
select matches(
  (select indexdef from pg_catalog.pg_indexes
    where schemaname = 'public' and indexname = 'eval_score_judge_judge_version_idx'),
  '\(judge, judge_version\)',
  'the index is on (judge, judge_version)'
);

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select message_id from public.eval_score$$,
  array['00000000-0000-0000-0005-0000000000aa'::uuid],
  'owner A reads only the scores of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select message_id from public.eval_score$$,
  array['00000000-0000-0000-0005-0000000000aa'::uuid],
  'staff A reads only the scores of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select results_eq(
  $$select message_id from public.eval_score$$,
  array['00000000-0000-0000-0005-0000000000bb'::uuid],
  'owner B reads only the scores of tenant B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty($$select id from public.eval_score$$, 'guest X reads no scores');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.eval_score$$, 'a stranger reads no scores');

select tests.authenticate_as_anon();
select throws_ok(
  $$select id from public.eval_score$$,
  '42501', null,
  'anon cannot read eval_score'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is_empty($$select id from public.eval_score$$, 'the conversation agent reads no scores');

-- Writes by authenticated --------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.eval_score (tenant_id, conversation_id, message_id, judge, judge_version,
      verdict, reason, model)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-0000000000aa', 'escalation', 'v1', 'pass', '', 'judge-model')$$,
  '42501', null,
  'owner A cannot insert a score'
);
select throws_ok(
  $$update public.eval_score set verdict = 'pass'$$,
  '42501', null,
  'owner A cannot update a score'
);
select throws_ok(
  $$delete from public.eval_score$$,
  '42501', null,
  'owner A cannot delete a score'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  $$insert into public.eval_score (tenant_id, conversation_id, message_id, judge, judge_version,
      verdict, reason, model)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-0000000000aa', 'escalation', 'v1', 'pass', '', 'judge-model')$$,
  '42501', null,
  'the conversation agent cannot insert a score'
);

-- UNIQUE and guards (postgres, like the service role) -----------------------------------------
select tests.clear_authentication();
select throws_ok(
  $$insert into public.eval_score (tenant_id, conversation_id, message_id, judge, judge_version,
      verdict, reason, model)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-0000000000aa', 'groundedness', 'v1', 'fail', '', 'judge-model')$$,
  '23505', null,
  'a second score of the same reply, judge and judge version is refused'
);
select lives_ok(
  $$insert into public.eval_score (tenant_id, conversation_id, message_id, judge, judge_version,
      verdict, reason, model)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-0000000000aa', 'groundedness', 'v1', 'fail', '', 'judge-model')
    on conflict (message_id, judge, judge_version) do nothing$$,
  'a repeated insert with on conflict do nothing does not fail'
);
select is(
  (select count(*)::integer from public.eval_score
    where message_id = '00000000-0000-0000-0005-0000000000aa'),
  1,
  'the repeated insert leaves one score'
);
select is(
  (select verdict from public.eval_score
    where message_id = '00000000-0000-0000-0005-0000000000aa'),
  'pass',
  'the repeated insert keeps the first verdict'
);
select lives_ok(
  $$insert into public.eval_score (tenant_id, conversation_id, message_id, judge, judge_version,
      verdict, reason, model)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-0000000000aa', 'groundedness', 'v2', 'pass', '', 'judge-model')$$,
  'a new judge version scores the same reply again'
);
select throws_ok(
  $$insert into public.eval_score (tenant_id, conversation_id, message_id, judge, judge_version,
      verdict, reason, model)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-00000000000a', 'groundedness', 'v1', 'pass', '', 'judge-model')$$,
  '23514', null,
  'a score on a guest message is refused'
);
select throws_ok(
  $$insert into public.eval_score (tenant_id, conversation_id, message_id, judge, judge_version,
      verdict, reason, model)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000b',
      '00000000-0000-0000-0005-0000000000bb', 'escalation', 'v1', 'pass', '', 'judge-model')$$,
  '23503', null,
  'a score of tenant A on a reply of tenant B fails the composite foreign key'
);
select throws_ok(
  $$update public.eval_score set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where message_id = '00000000-0000-0000-0005-0000000000aa'$$,
  '42501', null,
  'the tenant_id of a score cannot change'
);

-- llm_call purpose -----------------------------------------------------------------------------
select lives_ok(
  $$insert into public.llm_call (tenant_id, conversation_id, run_id, purpose, model, status,
      started_at, finished_at)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'run-eval', 'eval_judge', 'judge-model', 'ok', now(), now())$$,
  'llm_call accepts the eval_judge purpose'
);
select throws_ok(
  $$insert into public.llm_call (tenant_id, conversation_id, run_id, purpose, model, status,
      started_at, finished_at)
    values ('00000000-0000-0000-0000-00000000000a', null, 'run-eval', 'something_else',
      'judge-model', 'ok', now(), now())$$,
  '23514', null,
  'llm_call still rejects an unknown purpose'
);

select * from finish();
rollback;
