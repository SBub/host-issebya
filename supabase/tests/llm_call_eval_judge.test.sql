-- llm_call keeps the eval_judge purpose, which the offline judge calls use (moved from
-- eval_score.test.sql, whose table is unused since online evals run in PostHog).
begin;
select plan(2);
select tests.seed_two_tenants();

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
  'llm_call rejects an unknown purpose'
);

select * from finish();
rollback;
