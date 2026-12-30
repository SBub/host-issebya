-- The online eval pipeline moved to PostHog (20261230174638_drop_eval_score.sql): eval_score and
-- the functions of the old sampler, scorer and report are gone; the consent and candidate flow
-- stays, and llm_call keeps the eval_judge purpose, which the offline judge calls use.
begin;
select plan(10);
select tests.seed_two_tenants();

select hasnt_table('public', 'eval_score', 'table eval_score is dropped');
select hasnt_function('public', 'eval_reply_candidates', 'eval_reply_candidates is dropped');
select hasnt_function('public', 'eval_budget_today', 'eval_budget_today is dropped');
select hasnt_function('public', 'eval_online_report', 'eval_online_report is dropped');
select hasnt_function('private', 'eval_sample_bucket', 'eval_sample_bucket is dropped');
select hasnt_function('private', 'eval_score_before_insert', 'eval_score_before_insert is dropped');

select has_table('public', 'eval_candidate', 'table eval_candidate stays');
select has_function(
  'public', 'set_eval_consent', array['uuid', 'boolean'], 'set_eval_consent stays'
);

-- llm_call purpose (moved from eval_score.test.sql) ---------------------------------------------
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
