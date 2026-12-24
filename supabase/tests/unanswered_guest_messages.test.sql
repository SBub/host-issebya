-- public.unanswered_guest_messages (issue #32, D3 dual write repair): the newest guest message of
-- each conversation, older than min_age and younger than max_age, without an assistant reply, on a
-- unit with chat available; ids only; for the service role sweeper, never for users.
begin;
select plan(11);
select tests.seed_two_tenants();
-- Rows other suites left on other tenants (the seed tenant) must not reach this cross-tenant
-- function's output: chat off on every unit outside tenant A. The transaction rolls it back.
update public.property_unit set chat_enabled = false
  where tenant_id <> '00000000-0000-0000-0000-00000000000a';

-- Chat on for unit A, plus unit A9 of tenant A with chat off.
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';
update public.property_unit set chat_enabled = true where id = '00000000-0000-0000-0002-00000000000a';
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency,
  ical_export_token
) values (
  '00000000-0000-0000-0002-0000000000a9', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A9', 2, 9000, 'EUR', 'token-unit-a9'
);

-- One guest and one conversation per case. Conversation A of the fixture is answered and only
-- seconds old, so it never qualifies.
select tests.create_user(('00000000-0000-0000-0000-0000000000e' || n)::uuid, 'e' || n || '@test.local')
from generate_series(1, 7) as n;
insert into public.guest (id, user_id, name)
select ('00000000-0000-0000-0003-0000000000e' || n)::uuid,
  ('00000000-0000-0000-0000-0000000000e' || n)::uuid, 'Guest E' || n
from generate_series(1, 7) as n;
insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id)
select ('00000000-0000-0000-0004-0000000000e' || n)::uuid, '00000000-0000-0000-0000-00000000000a',
  ('00000000-0000-0000-0003-0000000000e' || n)::uuid, '00000000-0000-0000-0001-00000000000a',
  case when n = 7 then '00000000-0000-0000-0002-0000000000a9'::uuid
    else '00000000-0000-0000-0002-00000000000a'::uuid end
from generate_series(1, 7) as n;

-- (message id suffix, conversation, age): message ids ...0005-0000000e<n><k>.
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id, created_at)
select ('00000000-0000-0000-0005-0000000e' || v.suffix)::uuid, '00000000-0000-0000-0000-00000000000a',
  ('00000000-0000-0000-0004-0000000000e' || v.conv)::uuid, 'guest', 'Question ' || v.suffix,
  ('00000000-0000-0000-0007-0000000e' || v.suffix)::uuid, now() - v.age
from (values
  -- e1: 2 minutes old, unanswered: returned.
  ('0011', 1, interval '2 minutes'),
  -- e2: 30 seconds old: too young.
  ('0021', 2, interval '30 seconds'),
  -- e3: 5 minutes old, answered below.
  ('0031', 3, interval '5 minutes'),
  -- e4: 2 hours old: older than max_age.
  ('0041', 4, interval '2 hours'),
  -- e5: an older and a newer guest message, both old enough: only the newer one.
  ('0051', 5, interval '10 minutes'),
  ('0052', 5, interval '3 minutes'),
  -- e6: an old guest message superseded by one that is too young: nothing.
  ('0061', 6, interval '10 minutes'),
  ('0062', 6, interval '20 seconds'),
  -- e7: on the chat-off unit.
  ('0071', 7, interval '5 minutes')
) as v (suffix, conv, age);

insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id, created_at)
values (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-0000000000e3', 'assistant',
  'Answered', '00000000-0000-0000-0005-0000000e0031', now() - interval '4 minutes'
);

select set_eq(
  $$select tenant_id, conversation_id, message_id from public.unanswered_guest_messages()$$,
  $$values
    ('00000000-0000-0000-0000-00000000000a'::uuid, '00000000-0000-0000-0004-0000000000e1'::uuid,
      '00000000-0000-0000-0005-0000000e0011'::uuid),
    ('00000000-0000-0000-0000-00000000000a'::uuid, '00000000-0000-0000-0004-0000000000e5'::uuid,
      '00000000-0000-0000-0005-0000000e0052'::uuid)$$,
  'only the newest unanswered guest messages between 1 minute and 1 hour old, chat on'
);
select is(
  (select count(*)::int from public.unanswered_guest_messages(max_rows => 1)),
  1,
  'max_rows limits the batch'
);
select results_eq(
  $$select message_id from public.unanswered_guest_messages(max_rows => 1)$$,
  array['00000000-0000-0000-0005-0000000e0052'::uuid],
  'the oldest qualifying message comes first'
);
select set_eq(
  $$select message_id from public.unanswered_guest_messages(max_age => '3 hours')$$,
  array[
    '00000000-0000-0000-0005-0000000e0011'::uuid, '00000000-0000-0000-0005-0000000e0041'::uuid,
    '00000000-0000-0000-0005-0000000e0052'::uuid
  ],
  'a longer max_age includes the 2 hour old message'
);

-- Plan back to free: a message sent on pro stays the agent's; one sent on free is the host's, and
-- the older pro message behind it does not surface.
update public.tenant set plan = 'free' where id = '00000000-0000-0000-0000-00000000000a';
select set_eq(
  $$select message_id from public.unanswered_guest_messages()$$,
  array[
    '00000000-0000-0000-0005-0000000e0011'::uuid, '00000000-0000-0000-0005-0000000e0052'::uuid
  ],
  'after a downgrade the messages sent on pro are still returned'
);
savepoint free_message;
insert into public.message (id, tenant_id, conversation_id, role, content, client_message_id, created_at)
values (
  '00000000-0000-0000-0005-0000000e0012', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-0000000000e1', 'guest', 'Sent on free',
  '00000000-0000-0000-0007-0000000e0012', now() - interval '90 seconds'
);
select set_eq(
  $$select message_id from public.unanswered_guest_messages()$$,
  array['00000000-0000-0000-0005-0000000e0052'::uuid],
  'a message sent on free is not returned, nor the older one behind it'
);
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';
select set_eq(
  $$select message_id from public.unanswered_guest_messages()$$,
  array['00000000-0000-0000-0005-0000000e0052'::uuid],
  'an upgrade does not hand a message sent on free to the agent'
);
rollback to savepoint free_message;
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';

-- Who may call it ----------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.unanswered_guest_messages()$$,
  '42501', null,
  'a logged-in user cannot execute it'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-0000000000e1'
);
select throws_ok(
  $$select * from public.unanswered_guest_messages()$$,
  '42501', null,
  'an agent token cannot execute it'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.unanswered_guest_messages()$$,
  '42501', null,
  'anon cannot execute it'
);

select tests.clear_authentication();
select set_config('role', 'service_role', true);
select is(
  (select count(*)::int from public.unanswered_guest_messages()),
  2,
  'the service role executes it'
);

-- The service role has no usage on schema tests.
reset role;
select * from finish();
rollback;
