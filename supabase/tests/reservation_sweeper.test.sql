-- sweep_stale_reservations and quota_drift (issue #76, D4, D8): a reservation no run settled is
-- charged when its message has a reply and released otherwise, only after older_than, only for
-- only_tenant when given, idempotently; quota_drift reports a month whose used differs from its
-- reserved plus charged events. Both are service role only.
begin;
select plan(23);
select tests.seed_two_tenants();

update public.tenant set plan = 'pro';

insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
select ('00000000-0000-0000-0005-0000000003a' || n)::uuid,
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'guest',
  'Sweeper question ' || n, ('00000000-0000-0000-0007-0000000003a' || n)::uuid
from generate_series(1, 4) as n;
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
values ('00000000-0000-0000-0005-0000000003b1', '00000000-0000-0000-0000-00000000000b',
  '00000000-0000-0000-0004-00000000000b', 'guest', 'Sweeper question B',
  '00000000-0000-0000-0007-0000000003b1');

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select public.reserve_reply(('00000000-0000-0000-0005-0000000003a' || n)::uuid)
from generate_series(1, 4) as n;
select isnt_empty(
  $$select id from public.save_assistant_reply(
    '00000000-0000-0000-0005-0000000003a1', 'Check-in is at 15:00.', '{"fallback":false}'
  )$$,
  'the reply to A1 is saved and charged'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000003b1') ->> 'status',
  'reserved',
  'B1 is reserved'
);

-- A lost charge on A1, and A1 to A3 and B1 older than two hours; A4 is young.
select tests.clear_authentication();
update public.usage_event set status = 'reserved'
  where message_id = '00000000-0000-0000-0005-0000000003a1';
update public.usage_event set updated_at = now() - interval '3 hours'
  where message_id in (
    '00000000-0000-0000-0005-0000000003a1', '00000000-0000-0000-0005-0000000003a2',
    '00000000-0000-0000-0005-0000000003a3', '00000000-0000-0000-0005-0000000003b1'
  );

-- Sweep ------------------------------------------------------------------------------------------

select set_config('role', 'service_role', true);
create temp table swept on commit drop as
  select * from public.sweep_stale_reservations(only_tenant => '00000000-0000-0000-0000-00000000000a');
create temp table swept_again on commit drop as
  select * from public.sweep_stale_reservations(only_tenant => '00000000-0000-0000-0000-00000000000a');
reset role;

select results_eq(
  'select released, charged from swept',
  $$values (2, 1)$$,
  'the sweep releases the two stale unanswered reservations and charges the answered one'
);
select results_eq(
  $$select message_id, status from public.usage_event
    where tenant_id = '00000000-0000-0000-0000-00000000000a' order by message_id$$,
  $$values
    ('00000000-0000-0000-0005-0000000003a1'::uuid, 'charged'::text),
    ('00000000-0000-0000-0005-0000000003a2'::uuid, 'released'::text),
    ('00000000-0000-0000-0005-0000000003a3'::uuid, 'released'::text),
    ('00000000-0000-0000-0005-0000000003a4'::uuid, 'reserved'::text)$$,
  'answered is charged, stale unanswered are released, the young one stays reserved'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  2,
  'A''s used dropped by exactly the released count'
);
select is(
  (select status from public.usage_event where message_id = '00000000-0000-0000-0005-0000000003b1'),
  'reserved',
  'only_tenant leaves tenant B''s stale reservation alone'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000b'),
  1,
  'tenant B''s used is unchanged'
);
select results_eq(
  'select released, charged from swept_again',
  $$values (0, 0)$$,
  'a second sweep changes nothing'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  2,
  'a second sweep gives nothing back twice'
);

select set_config('role', 'service_role', true);
select throws_ok(
  $$select * from public.sweep_stale_reservations(older_than => interval '0')$$,
  '22023', 'sweep_stale_reservations: older_than must be positive',
  'older_than 0 is refused'
);
select throws_ok(
  $$select * from public.sweep_stale_reservations(older_than => interval '-1 hour')$$,
  '22023', 'sweep_stale_reservations: older_than must be positive',
  'a negative older_than is refused'
);
select results_eq(
  $$select released, charged from public.sweep_stale_reservations(
    max_rows => 0, only_tenant => '00000000-0000-0000-0000-00000000000b')$$,
  $$values (0, 0)$$,
  'max_rows 0 settles nothing'
);

-- Drift ------------------------------------------------------------------------------------------

select is_empty(
  $$select * from public.quota_drift('00000000-0000-0000-0000-00000000000a')$$,
  'no drift for A after the sweep'
);
select is_empty(
  $$select * from public.quota_drift('00000000-0000-0000-0000-00000000000b')$$,
  'no drift for B'
);
reset role;

update public.tenant_quota set used = used + 1
  where tenant_id = '00000000-0000-0000-0000-00000000000a';

select set_config('role', 'service_role', true);
select results_eq(
  $$select tenant_id, period_start, used, counted from public.quota_drift()
    where tenant_id in ('00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0000-00000000000b')$$,
  $$select '00000000-0000-0000-0000-00000000000a'::uuid,
    (date_trunc('month', now() at time zone 'utc'))::date, 3, 2$$,
  'quota_drift reports exactly the drifted month with used and counted'
);
reset role;

select ok(
  has_function_privilege(
    'service_role', 'public.sweep_stale_reservations(interval, integer, uuid)', 'execute'
  ),
  'service_role can execute sweep_stale_reservations'
);
select ok(
  has_function_privilege('service_role', 'public.quota_drift(uuid)', 'execute'),
  'service_role can execute quota_drift'
);

-- Callers ----------------------------------------------------------------------------------------

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  'select * from public.sweep_stale_reservations()', '42501', null,
  'the agent cannot sweep'
);
select throws_ok(
  'select * from public.quota_drift()', '42501', null, 'the agent cannot read the drift'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  'select * from public.sweep_stale_reservations()', '42501', null,
  'a member cannot sweep'
);
select throws_ok(
  'select * from public.quota_drift()', '42501', null, 'a member cannot read the drift'
);

select tests.authenticate_as_anon();
select throws_ok(
  'select * from public.sweep_stale_reservations()', '42501', null, 'anon cannot sweep'
);
select throws_ok(
  'select * from public.quota_drift()', '42501', null, 'anon cannot read the drift'
);

select * from finish();
rollback;
