-- public.ensure_conversation: one conversation per guest and property however often it is called
-- and whichever unit of the property is asked about; tenant_id and property_id come from the unit,
-- never from the caller; unknown units, callers without a guest row and anon are refused; a closed
-- conversation reopens, human and waiting_for_host stay as they are (issue #19).
begin;
select plan(22);
select tests.seed_two_tenants();

-- A second unit of property A, and a guest row for the stranger.
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency,
  ical_export_token
) values (
  '00000000-0000-0000-0002-0000000000aa', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A2', 2, 9000, 'EUR', 'token-unit-a2'
);
insert into public.guest (id, user_id, name) values (
  '00000000-0000-0000-0003-0000000000c1', '00000000-0000-0000-0000-0000000000c1', 'Stranger'
);

-- Chat is available on both units of tenant A (issue #19), so the cases below keep testing
-- idempotency; chat_availability.test.sql covers the refusals.
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';
update public.property_unit set chat_enabled = true
  where tenant_id = '00000000-0000-0000-0000-00000000000a';

create temporary table ids (label text primary key, id uuid) on commit drop;
grant all on ids to anon, authenticated;

-- Same unit twice, then another unit of the same property ------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
insert into ids select 'first', (public.ensure_conversation('00000000-0000-0000-0002-00000000000a')).id;
insert into ids select 'second', (public.ensure_conversation('00000000-0000-0000-0002-00000000000a')).id;
insert into ids select 'other_unit', (public.ensure_conversation('00000000-0000-0000-0002-0000000000aa')).id;

select is(
  (select id from ids where label = 'first'),
  (select id from ids where label = 'second'),
  'calling twice for the same unit returns the same conversation'
);
select is(
  (select id from ids where label = 'first'),
  (select id from ids where label = 'other_unit'),
  'another unit of the same property returns the same conversation'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.conversation
    where guest_id = '00000000-0000-0000-0003-0000000000c1'
      and property_id = '00000000-0000-0000-0001-00000000000a'),
  1,
  'exactly one conversation exists for the stranger and property A'
);
select results_eq(
  $$select tenant_id, property_id, property_unit_id, status from public.conversation
    where id = (select id from ids where label = 'first')$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, '00000000-0000-0000-0001-00000000000a'::uuid,
    '00000000-0000-0000-0002-00000000000a'::uuid, 'open'::text)$$,
  'the conversation is tenant A''s, on property A, keeps the first unit and is open'
);

-- A host of tenant B opening a chat on tenant A's unit -----------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select public.ensure_guest(null);
insert into ids select 'owner_b', (public.ensure_conversation('00000000-0000-0000-0002-00000000000a')).id;
select tests.clear_authentication();
select is(
  (select tenant_id from public.conversation where id = (select id from ids where label = 'owner_b')),
  '00000000-0000-0000-0000-00000000000a'::uuid,
  'tenant_id comes from the unit, not from the caller''s membership'
);

-- Refusals -------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select throws_ok(
  $$select public.ensure_conversation('00000000-0000-0000-0002-0000000000ff')$$,
  'P0002', 'unit not found',
  'an unknown unit is refused'
);
select tests.clear_authentication();
select is(
  (select count(*)::int from public.conversation where guest_id = '00000000-0000-0000-0003-0000000000c1'),
  1,
  'the refused call added no conversation'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select throws_ok(
  $$select public.ensure_conversation('00000000-0000-0000-0002-00000000000a')$$,
  'P0002', 'no guest profile, call ensure_guest first',
  'a logged-in user without a guest row is refused'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$select public.ensure_conversation('00000000-0000-0000-0002-00000000000a')$$,
  '42501', 'ensure_conversation requires a logged-in user',
  'an agent token (no sub) cannot open a conversation'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select public.ensure_conversation('00000000-0000-0000-0002-00000000000a')$$,
  '42501', null,
  'anon cannot call ensure_conversation'
);

-- Guest X: find, not create; RLS still limits what they read -----------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (public.ensure_conversation('00000000-0000-0000-0002-00000000000a')).id,
  '00000000-0000-0000-0004-00000000000a'::uuid,
  'guest X gets their existing conversation on property A'
);
select results_eq(
  $$select id from public.conversation order by id$$,
  array['00000000-0000-0000-0004-00000000000a'::uuid],
  'guest X still sees only their own conversation'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.conversation where guest_id = '00000000-0000-0000-0003-0000000000d1'),
  1,
  'guest X still has exactly one conversation'
);

-- A closed conversation reopens; human and waiting_for_host are kept ----------------------------
update public.conversation set status = 'closed' where id = (select id from ids where label = 'first');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
insert into ids select 'reopened', (public.ensure_conversation('00000000-0000-0000-0002-00000000000a')).id;
select is(
  (select id from ids where label = 'reopened'),
  (select id from ids where label = 'first'),
  'a closed conversation returns the same id'
);
select is(
  (select status from public.conversation where id = (select id from ids where label = 'first')),
  'open',
  'the closed conversation is open again'
);
select lives_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', (select id from ids where label = 'first'),
      'guest', 'I am back', '00000000-0000-0000-0007-0000000000c1')$$,
  'the guest can post into the reopened conversation'
);

select tests.clear_authentication();
update public.conversation set status = 'human' where id = (select id from ids where label = 'first');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is(
  (public.ensure_conversation('00000000-0000-0000-0002-00000000000a')).status,
  'human',
  'a human conversation keeps its status'
);

select tests.clear_authentication();
update public.conversation set status = 'waiting_for_host'
  where id = (select id from ids where label = 'first');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is(
  (public.ensure_conversation('00000000-0000-0000-0002-00000000000a')).status,
  'waiting_for_host',
  'a waiting_for_host conversation keeps its status'
);

select tests.clear_authentication();
select ok(
  not has_function_privilege('anon', 'public.ensure_conversation(uuid)', 'execute'),
  'anon has no execute privilege on ensure_conversation'
);
select ok(
  not has_function_privilege('anon', 'private.unit_location(uuid)', 'execute'),
  'anon has no execute privilege on private.unit_location'
);
select ok(
  has_function_privilege('anon', 'public.get_public_unit(uuid)', 'execute'),
  'anon may execute get_public_unit, the only one of these functions'
);
select col_is_unique(
  'public', 'conversation', array['guest_id', 'property_id'],
  'conversation (guest_id, property_id) is unique'
);

select * from finish();
rollback;
