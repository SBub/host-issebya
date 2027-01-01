-- The online eval functions (issue #93, D10): public.eval_reply_candidates picks the replies 10
-- minutes to 48 hours old (inclusive) in the deterministic sample that miss a score of a current
-- judge version, skipping fallback and old turns; public.eval_budget_today sums the judge cost of
-- the day and counts scored replies; public.eval_online_report counts verdicts per tenant. All
-- three are for the service role only. A fixed as_of far from now keeps real rows out.
begin;
select plan(24);
select tests.seed_two_tenants();

-- Replies of conversation A, each answering its own guest message. as_of = 2030-01-15 12:00 UTC.
--   e0001 one hour old, e0002 exactly 10 minutes, e0003 exactly 48 hours: in the window.
--   e0004 48 hours and a second, e0005 9 minutes: outside it. e0006: a fallback reply.
insert into public.message (
  id, tenant_id, conversation_id, role, content, client_message_id, created_at
)
select
  ('00000000-0000-0000-0005-0000000f000' || n)::uuid,
  '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a',
  'guest',
  'Question ' || n,
  ('00000000-0000-0000-0007-0000000f000' || n)::uuid,
  ts - interval '1 minute'
from (values
  (1, timestamptz '2030-01-15 11:00:00+00'),
  (2, timestamptz '2030-01-15 11:50:00+00'),
  (3, timestamptz '2030-01-13 12:00:00+00'),
  (4, timestamptz '2030-01-13 11:59:59+00'),
  (5, timestamptz '2030-01-15 11:51:00+00'),
  (6, timestamptz '2030-01-15 11:00:00+00')
) as r (n, ts);

insert into public.message (
  id, tenant_id, conversation_id, role, content, reply_to_message_id, created_at
)
select
  ('00000000-0000-0000-0005-0000000e000' || n)::uuid,
  '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a',
  'assistant',
  'Answer ' || n,
  ('00000000-0000-0000-0005-0000000f000' || n)::uuid,
  ts
from (values
  (1, timestamptz '2030-01-15 11:00:00+00'),
  (2, timestamptz '2030-01-15 11:50:00+00'),
  (3, timestamptz '2030-01-13 12:00:00+00'),
  (4, timestamptz '2030-01-13 11:59:59+00'),
  (5, timestamptz '2030-01-15 11:51:00+00'),
  (6, timestamptz '2030-01-15 11:00:00+00')
) as r (n, ts);

insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
select
  ('00000000-0000-0000-0005-0000000e000' || n)::uuid,
  '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a',
  pg_catalog.jsonb_build_object('messages', '[]'::jsonb, 'fallback', n = 6)
from pg_catalog.generate_series(1, 6) as n;

-- Sample bucket ------------------------------------------------------------------------------
-- The same constant as SAMPLE_BUCKET_FIXTURE in tests/online-evals/sample.unit.test.ts.
select is(
  private.eval_sample_bucket('00000000-0000-0000-0005-0000000000aa'),
  45,
  'the sample bucket of a fixed id is the same in SQL and TypeScript'
);
select is(
  private.eval_sample_bucket('00000000-0000-0000-0005-0000000000aa'),
  private.eval_sample_bucket('00000000-0000-0000-0005-0000000000aa'),
  'the sample bucket is deterministic'
);

-- Window, sample, skips ------------------------------------------------------------------------
select results_eq(
  $$select message_id from public.eval_reply_candidates('g1', 'e1', 100, 1000,
      '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')$$,
  array[
    '00000000-0000-0000-0005-0000000e0003'::uuid,
    '00000000-0000-0000-0005-0000000e0001'::uuid,
    '00000000-0000-0000-0005-0000000e0002'::uuid
  ],
  'percent 100 returns the replies in the inclusive window, oldest first, without the fallback'
);
select is_empty(
  $$select message_id from public.eval_reply_candidates('g1', 'e1', 0, 1000,
      '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')$$,
  'percent 0 returns nothing'
);
-- Buckets: e0001 55, e0002 93, e0003 25.
select results_eq(
  $$select message_id from public.eval_reply_candidates('g1', 'e1', 56, 1000,
      '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')$$,
  array[
    '00000000-0000-0000-0005-0000000e0003'::uuid,
    '00000000-0000-0000-0005-0000000e0001'::uuid
  ],
  'percent 56 keeps the replies whose bucket is below 56'
);
select results_eq(
  $$select message_id from public.eval_reply_candidates('g1', 'e1', 55, 1000,
      '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')$$,
  array['00000000-0000-0000-0005-0000000e0003'::uuid],
  'a bucket equal to the percent is outside the sample'
);
select results_eq(
  $$select message_id from public.eval_reply_candidates('g1', 'e1', 100, 1,
      '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')$$,
  array['00000000-0000-0000-0005-0000000e0003'::uuid],
  'max_rows limits the result to the oldest replies'
);
select results_eq(
  $$select message_id, missing_judges from public.eval_reply_candidates('g1', 'e1', 100, 1000,
      '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')$$,
  $$select message_id, missing_judges from public.eval_reply_candidates('g1', 'e1', 100, 1000,
      '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')$$,
  'two calls over the same window return the same rows'
);
select is(
  (select missing_judges from public.eval_reply_candidates('g1', 'e1', 100, 1000,
    '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')
    where message_id = '00000000-0000-0000-0005-0000000e0001'),
  array['groundedness', 'escalation'],
  'an unscored reply misses both judges'
);
select throws_ok(
  $$select * from public.eval_reply_candidates('g1', 'e1', 101)$$,
  '22023', null,
  'a sample percent above 100 is refused'
);
select throws_ok(
  $$select * from public.eval_reply_candidates('g1', 'e1', 20, 5001)$$,
  '22023', null,
  'more than 5000 rows are refused'
);

-- Scored replies -------------------------------------------------------------------------------
insert into public.eval_score (
  tenant_id, conversation_id, message_id, judge, judge_version, verdict, reason, model, created_at
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0005-0000000e0001', 'groundedness', 'g1', 'pass', '', 'judge',
    '2030-01-15 11:30:00+00');

select is(
  (select missing_judges from public.eval_reply_candidates('g1', 'e1', 100, 1000,
    '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')
    where message_id = '00000000-0000-0000-0005-0000000e0001'),
  array['escalation'],
  'a reply scored by one judge misses only the other'
);

insert into public.eval_score (
  tenant_id, conversation_id, message_id, judge, judge_version, verdict, reason, model, created_at
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0005-0000000e0001', 'escalation', 'e1', 'pass', '', 'judge',
    '2030-01-15 11:30:00+00');

select is_empty(
  $$select message_id from public.eval_reply_candidates('g1', 'e1', 100, 1000,
      '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')
    where message_id = '00000000-0000-0000-0005-0000000e0001'$$,
  'a reply scored by both current judge versions is not picked again'
);
select is(
  (select missing_judges from public.eval_reply_candidates('g2', 'e1', 100, 1000,
    '2030-01-15 12:00:00+00', '00000000-0000-0000-0000-00000000000a')
    where message_id = '00000000-0000-0000-0005-0000000e0001'),
  array['groundedness'],
  'a new judge version picks the reply again for that judge'
);

-- Budget ---------------------------------------------------------------------------------------
insert into public.llm_call (
  tenant_id, conversation_id, run_id, purpose, model, cost_usd, status, started_at, finished_at
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'run-1',
    'eval_judge', 'judge', 0.002, 'ok', '2030-01-15 11:30:00+00', '2030-01-15 11:30:01+00'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'run-2',
    'eval_judge', 'judge', 0.003, 'ok', '2030-01-15 00:00:00+00', '2030-01-15 00:00:01+00'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'run-3',
    'guest_reply', 'model', 1.0, 'ok', '2030-01-15 11:30:00+00', '2030-01-15 11:30:01+00'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'run-4',
    'eval_judge', 'judge', 0.5, 'ok', '2030-01-14 06:00:00+00', '2030-01-14 06:00:01+00');

select is(
  (public.eval_budget_today('2030-01-15 12:00:00+00') ->> 'spent_usd')::numeric,
  0.005,
  'eval_budget_today sums only the eval_judge cost of the UTC day'
);
select is(
  public.eval_budget_today('2030-01-15 12:00:00+00') -> 'scored_by_tenant',
  '{"00000000-0000-0000-0000-00000000000a": 1}'::jsonb,
  'eval_budget_today counts distinct scored replies per tenant'
);

-- Report ---------------------------------------------------------------------------------------
-- e0001: grounded, should escalate and did (tp). e0002: not grounded, should have escalated and
-- did not (fn). e0003: unsure grounded, escalated but should have answered (fp). Reply B: should
-- escalate and did (tp, the seed's open question on guest message B).
insert into public.unanswered_question (tenant_id, conversation_id, message_id, question) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0005-0000000f0001', 'Question 1'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0005-0000000f0003', 'Question 3');

insert into public.eval_score (
  tenant_id, conversation_id, message_id, judge, judge_version, verdict, reason, model, created_at
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0005-0000000e0002', 'groundedness', 'g1', 'fail', '', 'judge',
    '2030-01-15 11:55:00+00'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0005-0000000e0002', 'escalation', 'e1', 'fail', '', 'judge',
    '2030-01-15 11:55:00+00'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0005-0000000e0003', 'groundedness', 'g1', 'unsure', '', 'judge',
    '2030-01-15 11:55:00+00'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0005-0000000e0003', 'escalation', 'e1', 'fail', '', 'judge',
    '2030-01-15 11:55:00+00'),
  -- An old judge version is not counted.
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0005-0000000e0003', 'groundedness', 'g0', 'fail', '', 'judge',
    '2030-01-15 11:55:00+00'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b',
    '00000000-0000-0000-0005-0000000000bb', 'escalation', 'e1', 'pass', '', 'judge',
    '2030-01-15 11:55:00+00');

select results_eq(
  $$select tenant_name, replies_scored, groundedness_pass, groundedness_fail,
      groundedness_unsure, escalation_tp, escalation_fp, escalation_fn, escalation_tn,
      escalation_unsure, judge_cost_usd
    from public.eval_online_report('2030-01-14 12:00:00+00', 'g1', 'e1')$$,
  $$values
    ('Tenant A', 3, 1, 1, 1, 1, 1, 1, 0, 0, 0.005::numeric),
    ('Tenant B', 1, 0, 0, 0, 1, 0, 0, 0, 0, 0::numeric)$$,
  'eval_online_report counts current-version verdicts and the judge cost per tenant'
);
select is_empty(
  $$select tenant_id from public.eval_online_report('2030-01-16 00:00:00+00', 'g1', 'e1')$$,
  'eval_online_report leaves out scores before since'
);

-- Privileges -----------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.eval_reply_candidates('g1', 'e1', 100)$$,
  '42501', null,
  'authenticated cannot execute eval_reply_candidates'
);
select throws_ok(
  $$select public.eval_budget_today()$$,
  '42501', null,
  'authenticated cannot execute eval_budget_today'
);
select throws_ok(
  $$select * from public.eval_online_report(now(), 'g1', 'e1')$$,
  '42501', null,
  'authenticated cannot execute eval_online_report'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.eval_reply_candidates('g1', 'e1', 100)$$,
  '42501', null,
  'anon cannot execute eval_reply_candidates'
);
select throws_ok(
  $$select public.eval_budget_today()$$,
  '42501', null,
  'anon cannot execute eval_budget_today'
);
select throws_ok(
  $$select * from public.eval_online_report(now(), 'g1', 'e1')$$,
  '42501', null,
  'anon cannot execute eval_online_report'
);

select * from finish();
rollback;
