-- public.claim_outbox test scope (issue #68, D6): only_tenant claims only that tenant's rows, as_of
-- judges due rows and expired leases at a virtual clock and leases from it, the worker's default
-- call never sees rows due only in the future, and as_of without only_tenant is refused.
begin;
select plan(10);
select tests.seed_two_tenants();

insert into public.outbox (
  id, tenant_id, kind, dedupe_key, status, attempts, send_after, locked_until
)
values
  -- A1: tenant a, due now.
  ('00000000-0000-0000-000f-000000000001', '00000000-0000-0000-0000-00000000000a',
    'host_new_question', 'test-scope-a1', 'pending', 0, now() - interval '10 minutes', null),
  -- B1: tenant b, due now.
  ('00000000-0000-0000-000f-000000000002', '00000000-0000-0000-0000-00000000000b',
    'host_new_question', 'test-scope-b1', 'pending', 0, now() - interval '10 minutes', null),
  -- A2: tenant a, due only at the virtual clock.
  ('00000000-0000-0000-000f-000000000003', '00000000-0000-0000-0000-00000000000a',
    'host_new_question', 'test-scope-a2', 'pending', 0, '2999-01-01', null),
  -- A3: tenant a, lease expired only at the virtual clock.
  ('00000000-0000-0000-000f-000000000004', '00000000-0000-0000-0000-00000000000a',
    'host_new_question', 'test-scope-a3', 'sending', 1, '2999-01-01', '2999-01-01');

select set_config('role', 'service_role', true);
create temp table claimed_a on commit drop as
  select id from public.claim_outbox(100, '00000000-0000-0000-0000-00000000000a')
  where id::text like '00000000-0000-0000-000f-%';
create temp table claimed_worker on commit drop as
  select id from public.claim_outbox(100)
  where id::text like '00000000-0000-0000-000f-%';
create temp table claimed_future on commit drop as
  select id from public.claim_outbox(100, '00000000-0000-0000-0000-00000000000a', '2999-06-01')
  where id::text like '00000000-0000-0000-000f-%';
reset role;

select set_eq(
  'select id from claimed_a',
  array['00000000-0000-0000-000f-000000000001'::uuid],
  'only_tenant claims only that tenant''s rows due now'
);
select set_eq(
  'select id from claimed_worker',
  array['00000000-0000-0000-000f-000000000002'::uuid],
  'the worker''s call takes the other tenant''s row and never sees rows due only in 2999'
);
select results_eq(
  $$select status, attempts from public.outbox where id = '00000000-0000-0000-000f-000000000002'$$,
  $$values ('sending'::text, 1)$$,
  'the tenant scoped claim left the other tenant''s row to the worker'
);
select set_eq(
  'select id from claimed_future',
  array[
    '00000000-0000-0000-000f-000000000001'::uuid, '00000000-0000-0000-000f-000000000003'::uuid,
    '00000000-0000-0000-000f-000000000004'::uuid
  ],
  'as_of claims the rows due and the leases expired at the virtual clock (A1''s real lease too)'
);
select results_eq(
  $$select status, locked_until from public.outbox
    where id in ('00000000-0000-0000-000f-000000000003', '00000000-0000-0000-000f-000000000004')
    order by id$$,
  $$values
    ('sending'::text, '2999-06-01'::timestamptz + interval '5 minutes'),
    ('sending'::text, '2999-06-01'::timestamptz + interval '5 minutes')$$,
  'the lease is taken from the virtual clock'
);

select set_config('role', 'service_role', true);
select throws_ok(
  $$select * from public.claim_outbox(10, null, '2999-06-01')$$,
  '22023',
  'claim_outbox: as_of needs only_tenant',
  'a virtual clock without a tenant is refused'
);
reset role;

select ok(
  not has_function_privilege(
    'authenticated', 'public.claim_outbox(integer, uuid, timestamptz)', 'execute'
  ),
  'authenticated cannot execute claim_outbox'
);
select ok(
  not has_function_privilege('anon', 'public.claim_outbox(integer, uuid, timestamptz)', 'execute'),
  'anon cannot execute claim_outbox'
);
select ok(
  has_function_privilege('service_role', 'public.claim_outbox(integer, uuid, timestamptz)', 'execute'),
  'service_role can execute claim_outbox'
);
select hasnt_function(
  'public', 'claim_outbox', array['integer'], 'the one-argument claim_outbox is gone'
);

select * from finish();
rollback;
