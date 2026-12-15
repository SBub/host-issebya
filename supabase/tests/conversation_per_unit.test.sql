-- One conversation per guest per unit (issue #44): ensure_conversation finds or creates the thread
-- of the unit asked about, two units of one property get two threads, the UNIQUE is on
-- (guest_id, property_unit_id), nulls (a deleted unit) never collide, and the migration's
-- duplicate guard refuses a database that still holds two threads for one guest and unit.
begin;
select plan(15);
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

update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';
update public.property_unit set chat_enabled = true
  where tenant_id = '00000000-0000-0000-0000-00000000000a';

create temporary table ids (label text primary key, id uuid) on commit drop;
grant all on ids to anon, authenticated;

-- The stranger on both units of property A ---------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
insert into ids select 'unit_a', (public.ensure_conversation('00000000-0000-0000-0002-00000000000a')).id;
insert into ids select 'unit_a_again', (public.ensure_conversation('00000000-0000-0000-0002-00000000000a')).id;
insert into ids select 'unit_a2', (public.ensure_conversation('00000000-0000-0000-0002-0000000000aa')).id;

select is(
  (select id from ids where label = 'unit_a'),
  (select id from ids where label = 'unit_a_again'),
  'the same unit twice returns the same conversation'
);
select isnt(
  (select id from ids where label = 'unit_a'),
  (select id from ids where label = 'unit_a2'),
  'another unit of the same property opens its own conversation'
);

select tests.clear_authentication();
select results_eq(
  $$select property_id, property_unit_id from public.conversation
    where id in (select id from ids where label in ('unit_a', 'unit_a2'))
    order by property_unit_id$$,
  $$values
    ('00000000-0000-0000-0001-00000000000a'::uuid, '00000000-0000-0000-0002-00000000000a'::uuid),
    ('00000000-0000-0000-0001-00000000000a'::uuid, '00000000-0000-0000-0002-0000000000aa'::uuid)$$,
  'each conversation keeps the unit asked about and both share property A'
);
select is(
  (select count(*)::int from public.conversation
    where guest_id = '00000000-0000-0000-0003-0000000000c1'
      and property_id = '00000000-0000-0000-0001-00000000000a'),
  2,
  'the stranger has two conversations on property A, one per unit'
);

-- Guest X on unit A2 gets their own thread, not the stranger's --------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
insert into ids select 'x_unit_a2', (public.ensure_conversation('00000000-0000-0000-0002-0000000000aa')).id;
select tests.clear_authentication();
select isnt(
  (select id from ids where label = 'x_unit_a2'),
  (select id from ids where label = 'unit_a2'),
  'another guest on the same unit gets their own conversation'
);
select is(
  (select guest_id from public.conversation where id = (select id from ids where label = 'x_unit_a2')),
  '00000000-0000-0000-0003-0000000000d1'::uuid,
  'guest X''s conversation on unit A2 is theirs'
);

-- Constraints, as postgres -------------------------------------------------------------------
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
      '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000a')$$,
  '23505', null,
  'a second conversation for the same guest and unit is refused'
);
select lives_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id)
    values
      ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
        '00000000-0000-0000-0001-00000000000a'),
      ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
        '00000000-0000-0000-0001-00000000000a')$$,
  'two conversations of one guest without a unit never collide'
);
select col_is_unique(
  'public', 'conversation', array['guest_id', 'property_unit_id'],
  'conversation (guest_id, property_unit_id) is unique'
);
select is(
  (select count(*)::int from pg_constraint
    where conrelid = 'public.conversation'::regclass
      and conname = 'conversation_guest_id_property_id_key'),
  0,
  'the per-property UNIQUE is gone'
);

-- The duplicate guard ------------------------------------------------------------------------
select lives_ok(
  $$select private.assert_unique_unit_conversations()$$,
  'the guard passes when no guest has two conversations on one unit'
);

alter table public.conversation drop constraint conversation_guest_id_property_unit_id_key;
insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id) values (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
  '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000a'
);
select throws_ok(
  $$select private.assert_unique_unit_conversations()$$,
  'P0001',
  'conversation has duplicate (guest_id, property_unit_id) rows; merge them before applying this migration',
  'the guard refuses a guest with two conversations on one unit'
);

select ok(
  not has_function_privilege('authenticated', 'private.assert_unique_unit_conversations()', 'execute'),
  'authenticated has no execute privilege on the guard'
);
select ok(
  not has_function_privilege('anon', 'private.assert_unique_unit_conversations()', 'execute'),
  'anon has no execute privilege on the guard'
);
select ok(
  has_function_privilege('authenticated', 'public.ensure_conversation(uuid)', 'execute'),
  'authenticated may still execute ensure_conversation'
);

select * from finish();
rollback;
