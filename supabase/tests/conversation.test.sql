-- Isolation for public.conversation: a guest reads only their own threads and opens new ones;
-- members and the agent read and change the status of their tenant's threads; only owners delete;
-- no caller can move a thread to another guest, tenant, or a unit of another property.
begin;
select plan(36);
select tests.seed_two_tenants();

-- A third conversation: guest Y on property A.
insert into public.conversation (id, tenant_id, guest_id, property_id) values (
  '00000000-0000-0000-0004-0000000000ab', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0003-0000000000d2', '00000000-0000-0000-0001-00000000000a'
);

-- Chat is available on unit B (issue #19), so a guest may open a conversation about it.
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000b';
update public.property_unit set chat_enabled = true
  where id = '00000000-0000-0000-0002-00000000000b';

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  $$select id from public.conversation order by id$$,
  array['00000000-0000-0000-0004-00000000000a'::uuid],
  'guest X sees only their own conversation'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select results_eq(
  $$select id from public.conversation order by id$$,
  array['00000000-0000-0000-0004-00000000000b'::uuid, '00000000-0000-0000-0004-0000000000ab'::uuid],
  'guest Y sees their two conversations and never guest X''s'
);

select tests.authenticate_as_anon();
select is_empty($$select id from public.conversation$$, 'anon sees no conversation');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.conversation$$, 'a stranger sees no conversation');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select id from public.conversation order by id$$,
  array['00000000-0000-0000-0004-00000000000a'::uuid, '00000000-0000-0000-0004-0000000000ab'::uuid],
  'owner A sees only the conversations of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select id from public.conversation order by id$$,
  array['00000000-0000-0000-0004-00000000000a'::uuid, '00000000-0000-0000-0004-0000000000ab'::uuid],
  'staff A sees only the conversations of tenant A'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select id from public.conversation order by id$$,
  array['00000000-0000-0000-0004-00000000000a'::uuid],
  'agent A of conversation A sees only conversation A, not the other conversation of tenant A'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);
select results_eq(
  $$select id from public.conversation order by id$$,
  array['00000000-0000-0000-0004-00000000000b'::uuid],
  'agent B sees only the conversation of tenant B'
);

-- Guest inserts and updates ------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select lives_ok(
  $$insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id, status)
    values ('00000000-0000-0000-0004-0000000000ba', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0003-0000000000d1', '00000000-0000-0000-0001-00000000000b',
      '00000000-0000-0000-0002-00000000000b', 'open')$$,
  'guest X opens a conversation on property B'
);
select isnt_empty(
  $$select id from public.conversation where id = '00000000-0000-0000-0004-0000000000ba'$$,
  'guest X sees the conversation they opened'
);
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0003-0000000000d2',
      '00000000-0000-0000-0001-00000000000a')$$,
  '42501', null,
  'guest X cannot open a conversation for guest Y'
);
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id, status)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000d1',
      '00000000-0000-0000-0001-00000000000a', 'human')$$,
  '42501', null,
  'guest X cannot open a conversation with a status other than open'
);
select is_empty(
  $$update public.conversation set status = 'human'
    where id = '00000000-0000-0000-0004-00000000000a' returning id$$,
  'guest X updating their own conversation affects no row (no guest update policy)'
);

-- Member and agent updates -------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select isnt_empty(
  $$update public.conversation set status = 'human'
    where id = '00000000-0000-0000-0004-00000000000a' returning id$$,
  'staff A hands conversation A over to a human'
);
select throws_ok(
  $$update public.conversation set guest_id = '00000000-0000-0000-0003-0000000000d2'
    where id = '00000000-0000-0000-0004-00000000000a'$$,
  '42501', null,
  'staff A cannot move a conversation to another guest (column privilege)'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is_empty(
  $$update public.conversation set status = 'waiting_for_host'
    where id = '00000000-0000-0000-0004-00000000000b' returning id$$,
  'owner A updating conversation B affects no row'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select isnt_empty(
  $$update public.conversation set status = 'waiting_for_host'
    where id = '00000000-0000-0000-0004-00000000000a' returning id$$,
  'agent A sets conversation A to waiting_for_host'
);
select is_empty(
  $$update public.conversation set status = 'waiting_for_host'
    where id = '00000000-0000-0000-0004-00000000000b' returning id$$,
  'agent A updating conversation B affects no row'
);
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000d2',
      '00000000-0000-0000-0001-0000000000aa')$$,
  '42501', null,
  'agent A cannot open a conversation'
);
select throws_ok(
  $$update public.conversation set guest_id = '00000000-0000-0000-0003-0000000000d2'
    where id = '00000000-0000-0000-0004-00000000000a'$$,
  '42501', null,
  'agent A cannot move a conversation to another guest (column privilege)'
);

select tests.clear_authentication();
select is(
  (select status from public.conversation where id = '00000000-0000-0000-0004-00000000000a'),
  'waiting_for_host',
  'the agent status update is stored'
);
select is(
  (select status from public.conversation where id = '00000000-0000-0000-0004-00000000000b'),
  'open',
  'conversation B is unchanged'
);

-- Deletes ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is_empty(
  $$delete from public.conversation
    where id = '00000000-0000-0000-0004-0000000000ab' returning id$$,
  'staff A cannot delete a conversation (owner only)'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select isnt_empty(
  $$delete from public.conversation
    where id = '00000000-0000-0000-0004-0000000000ab' returning id$$,
  'owner A deletes a conversation of tenant A'
);

-- Constraints, as postgres -------------------------------------------------------------------
select tests.clear_authentication();

-- A second property and unit of tenant A, to name a unit of another property of the same tenant.
insert into public.property (id, tenant_id, name, timezone) values (
  '00000000-0000-0000-0001-0000000000aa', '00000000-0000-0000-0000-00000000000a',
  'Property A2', 'Europe/Lisbon'
);
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values (
  '00000000-0000-0000-0002-0000000000ab', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-0000000000aa', 'room', 'Unit A2', 2, 100, 'EUR'
);
-- A guest with no conversation yet, so the foreign key tests never hit the UNIQUE first.
insert into public.guest (id, user_id) values (
  '00000000-0000-0000-0003-0000000000c1', '00000000-0000-0000-0000-0000000000c1'
);

select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
      '00000000-0000-0000-0001-00000000000b')$$,
  '23503', null,
  'a conversation of tenant A cannot point at a property of tenant B'
);
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
      '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000b')$$,
  '23503', null,
  'a conversation of tenant A cannot point at a unit of tenant B'
);
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
      '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-0000000000ab')$$,
  '23503', null,
  'a conversation cannot point at a unit of another property of the same tenant'
);
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000d1',
      '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000a')$$,
  '23505', null,
  'one conversation per guest per unit'
);
select throws_ok(
  $$update public.conversation set status = 'archived'
    where id = '00000000-0000-0000-0004-00000000000b'$$,
  '23514', null,
  'an unknown status is refused'
);
select throws_ok(
  $$update public.conversation set tenant_id = '00000000-0000-0000-0000-00000000000a'
    where id = '00000000-0000-0000-0004-00000000000b'$$,
  '42501', 'tenant_id is immutable',
  'tenant_id of a conversation is immutable'
);
select col_is_unique(
  'public', 'conversation', array['guest_id', 'property_unit_id'],
  'conversation (guest_id, property_unit_id) is unique'
);

-- Deleting a unit keeps its conversations (guest history survives) -----------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select isnt_empty(
  $$delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000a'
    returning id$$,
  'owner A deletes unit A'
);

select tests.clear_authentication();
select results_eq(
  $$select tenant_id, property_id, property_unit_id from public.conversation
    where id = '00000000-0000-0000-0004-00000000000a'$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid,
    '00000000-0000-0000-0001-00000000000a'::uuid, null::uuid)$$,
  'conversation A survives the unit delete with property_unit_id null, tenant and property kept'
);
select is(
  (select count(*)::int from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a'),
  2,
  'the messages of conversation A survive the unit delete'
);
select is(
  (select count(*)::int from public.message_turn
    where conversation_id = '00000000-0000-0000-0004-00000000000a'),
  1,
  'the turn data of conversation A survives the unit delete'
);

-- No closed status (issue #22) --------------------------------------------------------------
select tests.clear_authentication();
select throws_ok(
  $$update public.conversation set status = 'closed'
    where id = '00000000-0000-0000-0004-00000000000a'$$,
  '23514', null,
  'closed is refused by the status CHECK'
);

select * from finish();
rollback;
