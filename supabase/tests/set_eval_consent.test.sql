-- public.set_eval_consent (issue #106, D10): sets tenant.eval_consent and, when consent is revoked,
-- deletes only that tenant's eval_candidate rows in the same call; an unknown tenant returns no
-- row; service role only. Also the partial index on the eval_judge cost of llm_call (it served
-- public.eval_budget_today, dropped in 20261230174638_drop_eval_score.sql). Turning consent
-- off by any path, a plain update included, deletes the tenant's candidates through the
-- tenant_eval_consent_off trigger (issue #126).
begin;
select plan(20);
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

-- Lock -----------------------------------------------------------------------------------------
select ok(
  pg_catalog.pg_get_functiondef('public.set_eval_consent(uuid, boolean)'::regprocedure)
    ilike '%for no key update%',
  'set_eval_consent locks the tenant row FOR NO KEY UPDATE'
);
select ok(
  pg_catalog.pg_get_functiondef('public.set_eval_consent(uuid, boolean)'::regprocedure)
    not ilike '%for update;%',
  'set_eval_consent does not lock the tenant row FOR UPDATE'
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

-- A plain update turning consent off (issue #126) ----------------------------------------------
select has_trigger('public', 'tenant', 'tenant_eval_consent_off', 'tenant has the consent off trigger');
update public.tenant set eval_consent = false where id = '00000000-0000-0000-0000-00000000000b';
select is_empty(
  $$select id from public.eval_candidate where tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  'a plain update turning consent off deletes the tenant''s candidates'
);

update public.tenant set eval_consent = true where id = '00000000-0000-0000-0000-00000000000b';
insert into public.eval_candidate (tenant_id, unanswered_question_id, question, guest_message, answer)
values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0008-00000000000a', 'q', 'g', 'a'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0008-00000000000b', 'q', 'g', 'a')
on conflict (unanswered_question_id) do nothing;
-- Tenant A's consent is off: a leftover candidate (inserted directly) is not touched by updates
-- that do not turn consent from on to off.
update public.tenant set eval_consent = false where id = '00000000-0000-0000-0000-00000000000a';
select is(
  (select count(*)::integer from public.eval_candidate
    where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  1,
  'an update from false to false deletes nothing'
);
update public.tenant set eval_consent = true where id = '00000000-0000-0000-0000-00000000000a';
select is(
  (select count(*)::integer from public.eval_candidate
    where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  1,
  'an update from false to true deletes nothing'
);
update public.tenant set name = 'Tenant A renamed' where id = '00000000-0000-0000-0000-00000000000a';
select is(
  (select count(*)::integer from public.eval_candidate
    where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  1,
  'an update of another column deletes nothing'
);
update public.tenant set eval_consent = false where id = '00000000-0000-0000-0000-00000000000a';
select is(
  (select count(*)::integer from public.eval_candidate
    where tenant_id = '00000000-0000-0000-0000-00000000000b'),
  1,
  'a plain update turning consent off for tenant A leaves tenant B''s candidate'
);

set local role service_role;
select results_eq(
  $$select eval_consent, deleted_candidates
    from public.set_eval_consent('00000000-0000-0000-0000-00000000000b', false)$$,
  $$values (false, 1)$$,
  'with the trigger in place set_eval_consent still reports one deleted candidate'
);
reset role;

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
