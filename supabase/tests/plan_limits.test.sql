-- Plan limits and cost tracking (issue #59, D8): plan, tenant_quota, usage_event, llm_call, and
-- reserve_reply, charge_reply, release_reply, save_assistant_reply charging. One reply is counted
-- once per guest message, the limit holds, the 80 percent notice is queued once, and no tenant
-- sees or writes another's rows.
begin;
select plan(77);
select tests.seed_two_tenants();

update public.tenant set plan = 'pro';

-- Fresh guest messages in conversation A, one per reservation.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
select ('00000000-0000-0000-0005-0000000001a' || n)::uuid,
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'guest',
  'Question ' || n, ('00000000-0000-0000-0007-0000000001a' || n)::uuid
from generate_series(1, 9) as n;

create temp table period on commit drop as select private.current_period_start() as start;
grant select on period to authenticated, service_role;

-- Schema -----------------------------------------------------------------------------------------

select has_table('public', 'plan', 'table plan exists');
select has_table('public', 'tenant_quota', 'table tenant_quota exists');
select has_table('public', 'usage_event', 'table usage_event exists');
select has_table('public', 'llm_call', 'table llm_call exists');
select col_is_unique(
  'public', 'tenant_quota', array['tenant_id', 'period_start'],
  'one quota row per tenant and month'
);
select col_is_unique('public', 'usage_event', array['message_id'], 'one usage event per message');
select results_eq(
  'select name, included_replies, overage_percent from public.plan order by name',
  $$values ('free'::text, 0, 10), ('pro'::text, 500, 10)$$,
  'plan is seeded with free 0 and pro 500, both with 10 percent overage'
);
select throws_ok(
  $$update public.tenant set plan = 'gold' where id = '00000000-0000-0000-0000-00000000000a'$$,
  '23503', null,
  'a tenant plan must be a known plan'
);
select has_index(
  'public', 'llm_call', 'llm_call_tenant_id_started_at_idx', array['tenant_id', 'started_at'],
  'llm_call is indexed by tenant and start time'
);

-- Reserve ----------------------------------------------------------------------------------------

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000001a1'),
  '{"status": "reserved", "used": 1, "included": 500}'::jsonb,
  'the first reservation of the month creates the quota row and counts one reply'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000001a1'),
  '{"status": "reserved", "used": 1, "included": 500}'::jsonb,
  'a retried reservation of the same message does not count again'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.usage_event
    where message_id = '00000000-0000-0000-0005-0000000001a1' and status = 'reserved'),
  1,
  'one reserved usage event for the message'
);
select throws_ok(
  $$insert into public.tenant_quota (tenant_id, period_start, included, overage_percent)
    select '00000000-0000-0000-0000-00000000000a', start, 1, 10 from period$$,
  '23505', null,
  'a second quota row for the same tenant and month is refused'
);
select throws_ok(
  $$insert into public.usage_event (tenant_id, conversation_id, message_id, period_start)
    select '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-0000000001a1', start from period$$,
  '23505', null,
  'a second usage event for the same message is refused'
);
select throws_ok(
  $$update public.tenant_quota set used = -1 where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  '23514', null,
  'used never goes below 0'
);

-- Limit: included 2 gives a limit of 2 + ceil(0.2) = 3 ---------------------------------------------

update public.tenant_quota set included = 2, used = 3, warned_at = now()
  where tenant_id = '00000000-0000-0000-0000-00000000000a';

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000001a2'),
  '{"status": "limit_reached", "used": 3, "included": 2}'::jsonb,
  'at the limit the reservation is refused'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000001a2'),
  '{"status": "limit_reached", "used": 3, "included": 2}'::jsonb,
  'a retried refused reservation stays refused'
);

select tests.clear_authentication();
select is(
  (select status from public.usage_event where message_id = '00000000-0000-0000-0005-0000000001a2'),
  'released',
  'the refused reservation leaves its usage event released'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  3,
  'a refused reservation does not count'
);

-- Release ----------------------------------------------------------------------------------------

update public.tenant_quota set used = 1 where tenant_id = '00000000-0000-0000-0000-00000000000a';

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000001a3') ->> 'used',
  '2',
  'below the limit a reservation counts again'
);
select is(
  public.release_reply('00000000-0000-0000-0005-0000000001a3'),
  true,
  'release_reply gives the reserved reply back'
);
select is(
  public.release_reply('00000000-0000-0000-0005-0000000001a3'),
  false,
  'a second release changes nothing'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  null,
  'the agent cannot read tenant_quota'
);
select throws_ok(
  $$select public.release_reply('00000000-0000-0000-0005-0000000000ff')$$,
  '42501', 'message not found',
  'releasing an unknown message raises'
);
select throws_ok(
  $$select public.release_reply('00000000-0000-0000-0005-00000000000b')$$,
  '42501', 'message not found',
  'releasing another tenant''s message raises'
);

select tests.clear_authentication();
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  1,
  'one release gave back exactly one reply'
);

-- Charge -----------------------------------------------------------------------------------------

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.charge_reply('00000000-0000-0000-0005-0000000001a2'),
  false,
  'a released event is not charged'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000001a4') ->> 'status',
  'reserved',
  'a fresh message is reserved'
);
select is(
  public.charge_reply('00000000-0000-0000-0005-0000000001a4'),
  true,
  'a reserved event is charged'
);
select is(
  public.charge_reply('00000000-0000-0000-0005-0000000001a4'),
  false,
  'a charged event is not charged twice'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000001a5') ->> 'status',
  'reserved',
  'another fresh message is reserved'
);
select isnt_empty(
  $$select id from public.save_assistant_reply(
    '00000000-0000-0000-0005-0000000001a5', 'Check-in is at 15:00.', '{"fallback":false}'
  )$$,
  'the reply to the reserved message is saved'
);
select isnt_empty(
  $$select id from public.save_assistant_reply(
    '00000000-0000-0000-0005-0000000001a3', 'Sorry, something went wrong.', '{"fallback":true}'
  )$$,
  'the fallback reply to the released message is saved'
);
select isnt_empty(
  $$select id from public.save_assistant_reply(
    '00000000-0000-0000-0005-0000000001a2', 'The host will reply to you personally.',
    '{"fallback":true}'
  )$$,
  'the limit reply to the refused message is saved'
);

select tests.clear_authentication();
select results_eq(
  $$select message_id, status from public.usage_event
    where tenant_id = '00000000-0000-0000-0000-00000000000a' order by message_id$$,
  $$values
    ('00000000-0000-0000-0005-0000000001a1'::uuid, 'reserved'::text),
    ('00000000-0000-0000-0005-0000000001a2'::uuid, 'released'::text),
    ('00000000-0000-0000-0005-0000000001a3'::uuid, 'released'::text),
    ('00000000-0000-0000-0005-0000000001a4'::uuid, 'charged'::text),
    ('00000000-0000-0000-0005-0000000001a5'::uuid, 'charged'::text)$$,
  'save_assistant_reply charges a reserved reply and never a released one'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  3,
  'three replies counted: one reserved and two charged'
);

-- 80 percent notice ------------------------------------------------------------------------------

update public.tenant_quota set included = 10, used = 7, warned_at = null
  where tenant_id = '00000000-0000-0000-0000-00000000000a';
delete from public.outbox where kind = 'host_quota_warning';

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000001a6') ->> 'used',
  '8',
  'the eighth reply of ten is reserved'
);

select tests.clear_authentication();
create temp table first_warning on commit drop as
  select warned_at from public.tenant_quota
  where tenant_id = '00000000-0000-0000-0000-00000000000a';
select isnt(
  (select warned_at from first_warning),
  null,
  'crossing 80 percent sets warned_at'
);
select results_eq(
  $$select kind, payload from public.outbox
    where dedupe_key = (select 'quota-80-00000000-0000-0000-0000-00000000000a-' || start from period)$$,
  $$select 'host_quota_warning'::text,
    jsonb_build_object('tenant_id', '00000000-0000-0000-0000-00000000000a', 'period_start', start)
    from period$$,
  'crossing 80 percent queues one host_quota_warning with ids only'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000001a7') ->> 'used',
  '9',
  'the ninth reply of ten is reserved'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.outbox where kind = 'host_quota_warning'),
  1,
  'the next reservation queues no second warning'
);
select is(
  (select warned_at from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  (select warned_at from first_warning),
  'the next reservation leaves warned_at unchanged'
);

-- Callers ----------------------------------------------------------------------------------------

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.reserve_reply('00000000-0000-0000-0005-0000000001a8')$$,
  '42501', 'reserve_reply requires an agent token',
  'a logged-in member cannot reserve'
);
select throws_ok(
  $$select public.charge_reply('00000000-0000-0000-0005-0000000001a6')$$,
  '42501', 'charge_reply requires an agent token',
  'a logged-in member cannot charge'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$select public.reserve_reply('00000000-0000-0000-0005-0000000001a8')$$,
  '42501', 'reserve_reply requires an agent token',
  'the tenant token without a conversation cannot reserve'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  $$select public.reserve_reply('00000000-0000-0000-0005-00000000000b')$$,
  '42501', 'message not found',
  'the agent of conversation A cannot reserve tenant B''s guest message'
);
select throws_ok(
  $$select public.reserve_reply('00000000-0000-0000-0005-0000000000aa')$$,
  '42501', 'message not found',
  'an assistant message is not reservable'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select public.reserve_reply('00000000-0000-0000-0005-0000000001a8')$$,
  '42501', null,
  'anon cannot execute reserve_reply'
);

-- Isolation --------------------------------------------------------------------------------------

select tests.clear_authentication();
insert into public.llm_call (
  tenant_id, conversation_id, run_id, purpose, model, input_tokens, output_tokens, cost_usd,
  status, started_at, finished_at
) values (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'run-a',
  'guest_reply', 'test-model', 100, 10, 0.00012, 'ok', now(), now()
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select isnt_empty('select 1 from public.tenant_quota', 'owner A sees A''s quota');
select isnt_empty('select 1 from public.usage_event', 'owner A sees A''s usage events');
select isnt_empty('select 1 from public.llm_call', 'owner A sees A''s model calls');
select isnt_empty('select 1 from public.plan', 'owner A reads the plans');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select isnt_empty('select 1 from public.tenant_quota', 'staff A sees A''s quota');
select isnt_empty('select 1 from public.llm_call', 'staff A sees A''s model calls');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty('select 1 from public.tenant_quota', 'owner B sees no quota of A');
select is_empty('select 1 from public.usage_event', 'owner B sees no usage event of A');
select is_empty('select 1 from public.llm_call', 'owner B sees no model call of A');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty(
  $$select 1 from public.tenant_quota union all select 1 from public.usage_event
    union all select 1 from public.llm_call$$,
  'the stranger sees no quota, usage event or model call'
);

-- Direct writes refused --------------------------------------------------------------------------

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.tenant_quota (tenant_id, period_start, included, overage_percent)
    values ('00000000-0000-0000-0000-00000000000a', '2030-01-01', 1000, 10)$$,
  '42501', null,
  'owner A cannot insert a quota row'
);
select throws_ok(
  'update public.tenant_quota set used = 0', '42501', null, 'owner A cannot reset the counter'
);
select throws_ok(
  'delete from public.usage_event', '42501', null, 'owner A cannot delete usage events'
);
select throws_ok(
  $$update public.llm_call set cost_usd = 0$$, '42501', null, 'owner A cannot change a cost'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select throws_ok(
  'update public.tenant_quota set used = 0', '42501', null, 'the agent cannot reset the counter'
);
select throws_ok(
  $$update public.usage_event set status = 'released'$$, '42501', null,
  'the agent cannot change a usage event'
);
select throws_ok(
  $$insert into public.usage_event (tenant_id, conversation_id, message_id, period_start)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      '00000000-0000-0000-0005-0000000001a9', '2030-01-01')$$,
  '42501', null,
  'the agent cannot insert a usage event'
);
select throws_ok(
  'delete from public.llm_call', '42501', null, 'the agent cannot delete a model call'
);

-- llm_call inserts -------------------------------------------------------------------------------

select lives_ok(
  $$insert into public.llm_call (tenant_id, conversation_id, run_id, purpose, model, status,
      started_at, finished_at)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'run-1', 'guest_reply', 'test-model', 'ok', now(), now())$$,
  'the agent of conversation A records a model call of its conversation'
);
select lives_ok(
  $$insert into public.llm_call (tenant_id, conversation_id, run_id, purpose, model, status,
      error, started_at, finished_at)
    values ('00000000-0000-0000-0000-00000000000a', null, 'run-1', 'embedding', 'test-embed',
      'error', 'provider down', now(), now())$$,
  'the agent of conversation A records a failed call without a conversation'
);
select throws_ok(
  $$insert into public.llm_call (tenant_id, conversation_id, run_id, purpose, model, status,
      started_at, finished_at)
    values ('00000000-0000-0000-0000-00000000000b', null, 'run-1', 'guest_reply', 'test-model',
      'ok', now(), now())$$,
  '42501', null,
  'the agent of tenant A cannot record a call for tenant B'
);
select throws_ok(
  $$insert into public.llm_call (tenant_id, conversation_id, run_id, purpose, model, status,
      started_at, finished_at)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000b',
      'run-1', 'guest_reply', 'test-model', 'ok', now(), now())$$,
  '42501', null,
  'the agent of conversation A cannot record a call for another conversation'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select lives_ok(
  $$insert into public.llm_call (tenant_id, conversation_id, run_id, purpose, model, status,
      started_at, finished_at)
    values ('00000000-0000-0000-0000-00000000000a', null, 'run-2', 'embedding', 'test-embed',
      'ok', now(), now())$$,
  'the tenant token records an embedding call without a conversation'
);
select throws_ok(
  $$insert into public.llm_call (tenant_id, conversation_id, run_id, purpose, model, status,
      started_at, finished_at)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'run-2', 'embedding', 'test-embed', 'ok', now(), now())$$,
  '42501', null,
  'the tenant token cannot record a call for a conversation'
);

select tests.clear_authentication();
select throws_ok(
  $$insert into public.llm_call (tenant_id, run_id, purpose, model, status, error, started_at,
      finished_at)
    values ('00000000-0000-0000-0000-00000000000a', 'run-3', 'guest_reply', 'test-model', 'ok',
      'not an error', now(), now())$$,
  '23514', null,
  'an ok call carries no error'
);
select is(
  (select count(*)::int from public.llm_call
    where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  4,
  'the allowed agent inserts are stored'
);

-- Email context ----------------------------------------------------------------------------------

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.outbox_host_quota_email(
    '00000000-0000-0000-0000-00000000000a', (select start from period))$$,
  '42501', null,
  'a member cannot read the quota email context'
);

select tests.clear_authentication();
set local role service_role;
select results_eq(
  $$select recipients, tenant_name, used, included from public.outbox_host_quota_email(
    '00000000-0000-0000-0000-00000000000a', (select start from period))$$,
  $$values (array['owner-a@test.local', 'staff-a@test.local']::text[], 'Tenant A'::text, 9, 10)$$,
  'the quota email context holds the members, the tenant name, used and included'
);
select is_empty(
  $$select * from public.outbox_host_quota_email('00000000-0000-0000-0000-00000000000a', '2000-01-01')$$,
  'no context for a month without a quota row'
);
reset role;

select * from finish();
rollback;
