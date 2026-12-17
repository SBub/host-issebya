-- public.set_eval_consent (issue #106, D10): sets tenant.eval_consent and, when consent is revoked,
-- deletes only that tenant's eval_candidate rows in the same call; an unknown tenant returns no
-- row; service role only. Also the partial index serving public.eval_budget_today.
begin;
select plan(11);
select tests.seed_two_tenants();

-- Index ----------------------------------------------------------------------------------------
select has_index(
  'public', 'llm_call', 'llm_call_eval_judge_started_at_idx',
  'llm_call has the eval judge budget index'
);
select matches(
  (select indexdef from pg_catalog.pg_indexes
    where schemaname = 'public' and indexname = 'llm_call_eval_judge_started_at_idx'),
  '\(started_at\) WHERE \(purpose = ''eval_judge''',
  'the index is on started_at, partial on purpose eval_judge'
);

-- One candidate per tenant -----------------------------------------------------------------------
update public.tenant set eval_consent = true
  where id in ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b');
insert into public.eval_candidate (tenant_id, unanswered_question_id, question, guest_message, answer)
values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0008-00000000000a', 'q', 'g', 'a'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0008-00000000000b', 'q', 'g', 'a');

-- Revoking consent -------------------------------------------------------------------------------
set local role service_role;
select results_eq(
  $$select eval_consent, deleted_candidates
    from public.set_eval_consent('00000000-0000-0000-0000-00000000000a', false)$$,
  $$values (false, 1)$$,
  'revoking consent of tenant A reports the flag off and one deleted candidate'
);
reset role;
select is(
  (select eval_consent from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  false,
  'tenant A no longer consents'
);
select is_empty(
  $$select id from public.eval_candidate where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  'tenant A has no candidates left'
);
select is(
  (select count(*)::integer from public.eval_candidate
    where tenant_id = '00000000-0000-0000-0000-00000000000b'),
  1,
  'tenant B keeps its candidate'
);

-- Granting consent again deletes nothing ---------------------------------------------------------
set local role service_role;
select results_eq(
  $$select eval_consent, deleted_candidates
    from public.set_eval_consent('00000000-0000-0000-0000-00000000000b', true)$$,
  $$values (true, 0)$$,
  'granting consent of tenant B reports the flag on and nothing deleted'
);
reset role;
select is(
  (select count(*)::integer from public.eval_candidate
    where tenant_id = '00000000-0000-0000-0000-00000000000b'),
  1,
  'tenant B still has its candidate'
);

-- Unknown tenant ---------------------------------------------------------------------------------
set local role service_role;
select is_empty(
  $$select * from public.set_eval_consent('00000000-0000-0000-0000-0000000000ff', false)$$,
  'an unknown tenant returns no row'
);
reset role;

-- Members and anon -------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.set_eval_consent('00000000-0000-0000-0000-00000000000a', true)$$,
  '42501', null,
  'owner A cannot call set_eval_consent'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.set_eval_consent('00000000-0000-0000-0000-00000000000a', true)$$,
  '42501', null,
  'anon cannot call set_eval_consent'
);
select tests.clear_authentication();

select * from finish();
rollback;
