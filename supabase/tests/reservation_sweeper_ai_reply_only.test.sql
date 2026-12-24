-- sweep_stale_reservations charges only a real AI reply (issue #84, D8). The limit reply and the
-- fallback or holding reply are saved with message_turn.turn_messages.fallback = true and are never
-- charged: (a) a released event that already holds the limit reply is re-reserved by a rerun, the
-- rerun's save charges nothing, and the sweep releases it with no drift; (b) a stale reservation
-- whose only reply is the limit or the fallback reply is released, a real AI reply is charged.
begin;
select plan(22);
select tests.seed_two_tenants();

update public.tenant set plan = 'pro';

insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id)
select ('00000000-0000-0000-0005-0000000004a' || n)::uuid,
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a', 'guest',
  'AI reply only question ' || n, ('00000000-0000-0000-0007-0000000004a' || n)::uuid
from generate_series(1, 4) as n;

-- A2 to A4 reserved first, so every counted reply has its event.
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select public.reserve_reply(('00000000-0000-0000-0005-0000000004a' || n)::uuid)
from generate_series(2, 4) as n;

-- (a) Re-reserve of a released event that holds the limit reply --------------------------------

-- The month at its limit: included 3, no overage, used 3.
select tests.clear_authentication();
update public.tenant_quota set included = 3, overage_percent = 0
  where tenant_id = '00000000-0000-0000-0000-00000000000a';

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000004a1') ->> 'status',
  'limit_reached',
  'A1 hits the limit'
);
create temp table limit_reply on commit drop as
  select id from public.save_assistant_reply(
    '00000000-0000-0000-0005-0000000004a1', 'The host will reply to you personally.',
    '{"fallback":true}'
  );

select tests.clear_authentication();
select is(
  (select status from public.usage_event where message_id = '00000000-0000-0000-0005-0000000004a1'),
  'released',
  'the limit reply leaves A1''s event released'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  3,
  'the limit reply counts nothing'
);

-- The month gets room; a manual rerun of the run reserves A1 again.
update public.tenant_quota set included = 500
  where tenant_id = '00000000-0000-0000-0000-00000000000a';

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.reserve_reply('00000000-0000-0000-0005-0000000004a1') ->> 'status',
  'reserved',
  'the rerun re-reserves the released A1'
);
select is(
  (select id from public.save_assistant_reply(
    '00000000-0000-0000-0005-0000000004a1', 'An AI answer', '{"fallback":false}'
  )),
  (select id from limit_reply),
  'the rerun''s save returns the existing limit reply'
);

select tests.clear_authentication();
select is(
  (select status from public.usage_event where message_id = '00000000-0000-0000-0005-0000000004a1'),
  'reserved',
  'A1 stays reserved: the rerun''s save charged nothing'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  4,
  'the re-reservation counted one reply'
);

update public.usage_event set updated_at = now() - interval '3 hours'
  where message_id = '00000000-0000-0000-0005-0000000004a1';

select set_config('role', 'service_role', true);
select results_eq(
  $$select released, charged from public.sweep_stale_reservations(
    only_tenant => '00000000-0000-0000-0000-00000000000a')$$,
  $$values (1, 0)$$,
  'the sweep releases the re-reserved A1 whose only reply is the limit reply'
);
reset role;

select is(
  (select status from public.usage_event where message_id = '00000000-0000-0000-0005-0000000004a1'),
  'released',
  'A1 is released'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  3,
  'used is back to its value before the re-reservation'
);

select set_config('role', 'service_role', true);
select is_empty(
  $$select * from public.quota_drift('00000000-0000-0000-0000-00000000000a')$$,
  'no drift after the re-reserved A1 is released'
);
reset role;

-- (b) A stale reservation whose only reply is the limit or the fallback reply -------------------

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select isnt_empty(
  $$select id from public.save_assistant_reply(
    '00000000-0000-0000-0005-0000000004a2', 'The host will reply to you personally.',
    '{"fallback":true}'
  )$$,
  'A2 gets the limit reply'
);
select isnt_empty(
  $$select id from public.save_assistant_reply(
    '00000000-0000-0000-0005-0000000004a3', 'Sorry, I cannot answer right now. The host will reply.',
    '{"fallback":true}'
  )$$,
  'A3 gets the fallback reply'
);
select isnt_empty(
  $$select id from public.save_assistant_reply(
    '00000000-0000-0000-0005-0000000004a4', 'Check-in is at 15:00.', '{"fallback":false}'
  )$$,
  'A4 gets a real AI reply'
);

-- A lost settle on A2 to A4: forced back to reserved, older than two hours.
select tests.clear_authentication();
update public.usage_event set status = 'reserved', updated_at = now() - interval '3 hours'
  where message_id in (
    '00000000-0000-0000-0005-0000000004a2', '00000000-0000-0000-0005-0000000004a3',
    '00000000-0000-0000-0005-0000000004a4'
  );

select set_config('role', 'service_role', true);
create temp table swept on commit drop as
  select * from public.sweep_stale_reservations(only_tenant => '00000000-0000-0000-0000-00000000000a');
create temp table swept_again on commit drop as
  select * from public.sweep_stale_reservations(only_tenant => '00000000-0000-0000-0000-00000000000a');
reset role;

select results_eq(
  'select released, charged from swept',
  $$values (2, 1)$$,
  'the sweep releases the limit and fallback replies and charges the AI reply'
);
select results_eq(
  $$select message_id, status from public.usage_event
    where tenant_id = '00000000-0000-0000-0000-00000000000a' order by message_id$$,
  $$values
    ('00000000-0000-0000-0005-0000000004a1'::uuid, 'released'::text),
    ('00000000-0000-0000-0005-0000000004a2'::uuid, 'released'::text),
    ('00000000-0000-0000-0005-0000000004a3'::uuid, 'released'::text),
    ('00000000-0000-0000-0005-0000000004a4'::uuid, 'charged'::text)$$,
  'only the AI reply is charged'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  1,
  'used dropped by exactly the two released reservations'
);
select results_eq(
  'select released, charged from swept_again',
  $$values (0, 0)$$,
  'a second sweep changes nothing'
);
select is(
  (select used from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  1,
  'a second sweep gives nothing back twice'
);

select set_config('role', 'service_role', true);
select is_empty(
  $$select * from public.quota_drift('00000000-0000-0000-0000-00000000000a')$$,
  'no drift after the sweep'
);
reset role;

select is(
  (select count(*)::integer from public.message
    where tenant_id = '00000000-0000-0000-0000-00000000000a' and role = 'assistant'
      and reply_to_message_id in (
        '00000000-0000-0000-0005-0000000004a1', '00000000-0000-0000-0005-0000000004a2',
        '00000000-0000-0000-0005-0000000004a3', '00000000-0000-0000-0005-0000000004a4'
      )),
  4,
  'every reply is kept: the sweep only settles the usage events'
);
select is(
  (select content from public.message
    where reply_to_message_id = '00000000-0000-0000-0005-0000000004a1' and role = 'assistant'),
  'The host will reply to you personally.',
  'A1 still holds the limit reply, not the rerun''s AI answer'
);

select * from finish();
rollback;
