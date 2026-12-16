-- public.claim_outbox lease limit (issue #62, D6): an expired sending row with attempts >= 5
-- (MAX_ATTEMPTS in apps/guest-communication-agent/src/outbox/backoff.ts) is marked failed with
-- 'lease expired too often' and not returned; attempts 4 is still reclaimed; a live lease is left
-- alone.
begin;
select plan(8);
select tests.seed_two_tenants();

insert into public.outbox (
  id, tenant_id, kind, dedupe_key, status, attempts, send_after, locked_until
)
select ('00000000-0000-0000-000d-00000000000' || v.n)::uuid,
  '00000000-0000-0000-0000-00000000000a', 'host_new_question', 'lease-limit-test-' || v.n,
  'sending', v.attempts, now() - interval '10 minutes', now() + v.lease
from (values
  -- 1: exhausted, lease expired.
  (1, 5, interval '-1 second'),
  -- 2: beyond the limit, lease expired.
  (2, 7, interval '-1 second'),
  -- 3: one attempt left, lease expired.
  (3, 4, interval '-1 second'),
  -- 4: exhausted but a live worker holds it.
  (4, 5, interval '1 minute')
) as v (n, attempts, lease);

select set_config('role', 'service_role', true);
select set_eq(
  $$select id from public.claim_outbox(100)
    where id::text like '00000000-0000-0000-000d-%'$$,
  array['00000000-0000-0000-000d-000000000003'::uuid],
  'claim_outbox returns only the expired row with an attempt left'
);
reset role;

select results_eq(
  $$select id, status, attempts, last_error, locked_until, sent_at from public.outbox
    where id in ('00000000-0000-0000-000d-000000000001', '00000000-0000-0000-000d-000000000002')
    order by id$$,
  $$values
    ('00000000-0000-0000-000d-000000000001'::uuid, 'failed'::text, 5,
      'lease expired too often'::text, null::timestamptz, null::timestamptz),
    ('00000000-0000-0000-000d-000000000002'::uuid, 'failed'::text, 7,
      'lease expired too often'::text, null::timestamptz, null::timestamptz)$$,
  'exhausted expired rows are failed with attempts unchanged and no lease'
);
select results_eq(
  $$select status, attempts, locked_until from public.outbox
    where id = '00000000-0000-0000-000d-000000000003'$$,
  $$values ('sending'::text, 5, now() + interval '5 minutes')$$,
  'the row with an attempt left is claimed: attempts 5, a fresh 5 minute lease'
);
select results_eq(
  $$select status, attempts, last_error from public.outbox
    where id = '00000000-0000-0000-000d-000000000004'$$,
  $$values ('sending'::text, 5, null::text)$$,
  'a live lease is left alone even at attempts 5'
);

select set_config('role', 'service_role', true);
select is_empty(
  $$select id from public.claim_outbox(100)
    where id::text like '00000000-0000-0000-000d-%'$$,
  'a second claim returns none of the rows'
);
reset role;

select ok(
  pg_catalog.pg_get_functiondef('public.claim_outbox(integer, uuid, timestamptz)'::regprocedure)
    ilike '%for update skip locked%',
  'claim_outbox still locks with FOR UPDATE SKIP LOCKED'
);
select ok(
  not has_function_privilege('authenticated', 'public.claim_outbox(integer, uuid, timestamptz)', 'execute'),
  'authenticated cannot execute claim_outbox'
);
select ok(
  has_function_privilege('service_role', 'public.claim_outbox(integer, uuid, timestamptz)', 'execute'),
  'service_role can execute claim_outbox'
);

select * from finish();
rollback;
