-- reserve_reply after a release and with a frozen overage (issue #76, D8): a reply given back by a
-- failed run is reserved again when the month has room, only a real limit answers limit_reached,
-- and the limit of a month uses the overage_percent frozen on its quota row, not the plan's
-- current one.
begin;
select plan(26);
select tests.seed_two_tenants();

update public.tenant set plan = 'pro';

insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
select ('00000000-0000-0000-0005-0000000002a' || n)::uuid,
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'guest',
  'Rerun question ' || n, ('00000000-0000-0000-0007-0000000002a' || n)::uuid
from generate_series(1, 4) as n;

create temp table period on commit drop as select private.current_period_start() as start;
grant select on period to authenticated, service_role;

select has_column(
  'public', 'tenant_quota', 'overage_percent', 'tenant_quota has overage_percent'
);
select col_not_null(
  'public', 'tenant_quota', 'overage_percent', 'tenant_quota.overage_percent is not null'
);

-- Released by a failed run, reserved again ------------------------------------------------------

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000002a1'),
  '{"status": "reserved", "used": 1, "included": 500}'::jsonb,
  'the first reservation counts one reply'
);

select tests.clear_authentication();
select is(
  (select overage_percent from public.tenant_quota
    where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  10,
  'the month''s row freezes the plan''s overage_percent'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.release_reply('00000000-0000-0000-0005-0000000002a1'),
  true,
  'the failed run gives the reply back'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000002a1'),
  '{"status": "reserved", "used": 1, "included": 500}'::jsonb,
  'a rerun under the limit reserves the released reply again'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000002a1'),
  '{"status": "reserved", "used": 1, "included": 500}'::jsonb,
  'a retried step of the rerun does not count again'
);

select tests.clear_authentication();
select is(
  (select status from public.usage_event where message_id = '00000000-0000-0000-0005-0000000002a1'),
  'reserved',
  'the re-reserved event is reserved'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.release_reply('00000000-0000-0000-0005-0000000002a1'),
  true,
  'a re-reserved reply can be given back again'
);

select tests.clear_authentication();
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  0,
  'every release gave back exactly what was counted'
);

-- Released and the month at the limit: still refused -------------------------------------------

update public.tenant_quota set included = 2, used = 3, warned_at = now()
  where tenant_id = '00000000-0000-0000-0000-00000000000a';

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000002a1'),
  '{"status": "limit_reached", "used": 3, "included": 2}'::jsonb,
  'a released reply at the limit is refused'
);

select tests.clear_authentication();
select is(
  (select status from public.usage_event where message_id = '00000000-0000-0000-0005-0000000002a1'),
  'released',
  'the refused event stays released'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  3,
  'a refused rerun does not count'
);

-- A refused event whose month gets room is reserved again ----------------------------------------

update public.tenant_quota set used = 2 where tenant_id = '00000000-0000-0000-0000-00000000000a';

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000002a1'),
  '{"status": "reserved", "used": 3, "included": 2}'::jsonb,
  'a refused event is reserved once the month has room'
);

-- Released in an earlier month, counted in the current one ---------------------------------------

select tests.clear_authentication();
update public.tenant_quota set included = 500, used = 1, warned_at = null
  where tenant_id = '00000000-0000-0000-0000-00000000000a';

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000002a2') ->> 'used',
  '2',
  'a fresh message is reserved'
);
select is(
  public.release_reply('00000000-0000-0000-0005-0000000002a2'),
  true,
  'and released'
);

select tests.clear_authentication();
update public.usage_event
  set period_start = (select (start - interval '1 month')::date from period)
  where message_id = '00000000-0000-0000-0005-0000000002a2';

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000002a2') ->> 'used',
  '2',
  'a reply released last month is counted in the current month'
);

select tests.clear_authentication();
select is(
  (select period_start from public.usage_event
    where message_id = '00000000-0000-0000-0005-0000000002a2'),
  (select start from period),
  'the re-reserved event moves to the current month'
);

-- Frozen overage: a plan change mid-month does not move the limit --------------------------------

update public.tenant_quota set included = 2 where tenant_id = '00000000-0000-0000-0000-00000000000a';
update public.plan set overage_percent = 0 where name = 'pro';

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000002a3'),
  '{"status": "reserved", "used": 3, "included": 2}'::jsonb,
  'the month''s frozen 10 percent still allows 2 + 1 replies'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000002a4'),
  '{"status": "limit_reached", "used": 3, "included": 2}'::jsonb,
  'the next reply is refused at the month''s limit'
);

-- outbox_host_quota_email and quota_drift --------------------------------------------------------

select tests.clear_authentication();
select set_config('role', 'service_role', true);
select is(
  (select overage_percent from public.outbox_host_quota_email(
    '00000000-0000-0000-0000-00000000000a', (select start from period))),
  10,
  'the quota email context carries the month''s overage_percent'
);
select is_empty(
  $$select * from public.quota_drift('00000000-0000-0000-0000-00000000000a')$$,
  'used equals the reserved plus charged events after every rerun'
);
reset role;

select ok(
  has_function_privilege(
    'service_role', 'public.outbox_host_quota_email(uuid, date)', 'execute'
  ),
  'service_role can execute outbox_host_quota_email'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.outbox_host_quota_email(
    '00000000-0000-0000-0000-00000000000a', (select start from period))$$,
  '42501', null,
  'a member cannot execute outbox_host_quota_email'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.outbox_host_quota_email(
    '00000000-0000-0000-0000-00000000000a', '2030-01-01')$$,
  '42501', null,
  'anon cannot execute outbox_host_quota_email'
);

select tests.clear_authentication();
select results_eq(
  $$select message_id, status from public.usage_event
    where tenant_id = '00000000-0000-0000-0000-00000000000a' order by message_id$$,
  $$values
    ('00000000-0000-0000-0005-0000000002a1'::uuid, 'reserved'::text),
    ('00000000-0000-0000-0005-0000000002a2'::uuid, 'reserved'::text),
    ('00000000-0000-0000-0005-0000000002a3'::uuid, 'reserved'::text),
    ('00000000-0000-0000-0005-0000000002a4'::uuid, 'released'::text)$$,
  'three replies reserved, the one over the limit released'
);

select * from finish();
rollback;
