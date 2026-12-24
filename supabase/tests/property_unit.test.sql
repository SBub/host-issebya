-- Tenant isolation for public.property_unit: members (owners and staff) read and update their
-- tenant's units, only owners insert and delete, a unit can never point at or move into another
-- tenant. Copy this file's structure for every new tenant table.
begin;
select plan(29);
select tests.seed_two_tenants();

-- A second unit of tenant A with fixed old timestamps, to see updated_at advance (now() is
-- constant inside one transaction, so the seed's timestamps cannot be compared).
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency,
  created_at, updated_at
) values (
  '00000000-0000-0000-0002-0000000000aa', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Old unit A', 2, 5000, 'EUR',
  '2000-01-01 00:00:00+00', '2000-01-01 00:00:00+00'
);

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select id from public.property_unit order by id$$,
  array['00000000-0000-0000-0002-00000000000a'::uuid, '00000000-0000-0000-0002-0000000000aa'::uuid],
  'owner A sees only the units of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select id from public.property_unit order by id$$,
  array['00000000-0000-0000-0002-00000000000a'::uuid, '00000000-0000-0000-0002-0000000000aa'::uuid],
  'staff A sees only the units of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.property_unit$$, 'a stranger sees no unit');

select tests.authenticate_as_anon();
select is_empty($$select id from public.property_unit$$, 'anon sees no unit');

-- Inserts ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      'room', 'Sneaky', 2, 100, 'EUR')$$,
  '42501', null,
  'owner A cannot insert a unit into tenant B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select throws_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'room', 'Staff unit', 2, 100, 'EUR')$$,
  '42501', null,
  'staff A cannot insert a unit (owner only)'
);

-- Composite foreign key, as postgres so RLS cannot be what refuses it.
select tests.clear_authentication();
select throws_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000b',
      'room', 'Crossed', 2, 100, 'EUR')$$,
  '23503', null,
  'a unit of tenant A cannot point at a property of tenant B'
);

-- Updates ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is_empty(
  $$update public.property_unit set name = 'Hacked'
    where id = '00000000-0000-0000-0002-00000000000b' returning id$$,
  'owner A updating unit B affects no row'
);
select throws_ok(
  $$update public.property_unit
    set tenant_id = '00000000-0000-0000-0000-00000000000b',
        property_id = '00000000-0000-0000-0001-00000000000b'
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  '42501', null,
  'owner A cannot move a unit into tenant B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is_empty(
  $$select id from public.property_unit where id = '00000000-0000-0000-0002-00000000000b'$$,
  'staff A cannot read unit B by id'
);
select throws_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      'room', 'Staff sneaky', 2, 100, 'EUR')$$,
  '42501', null,
  'staff A cannot insert a unit into tenant B'
);
select is_empty(
  $$update public.property_unit set name = 'Staff hack'
    where id = '00000000-0000-0000-0002-00000000000b' returning id$$,
  'staff A updating unit B affects no row'
);
select isnt_empty(
  $$update public.property_unit set nightly_price_cents = 12345
    where id = '00000000-0000-0000-0002-0000000000aa' returning id$$,
  'staff A can update a unit of tenant A'
);

-- Deletes ------------------------------------------------------------------------------------
select is_empty(
  $$delete from public.property_unit
    where id = '00000000-0000-0000-0002-00000000000a' returning id$$,
  'staff A cannot delete a unit (owner only)'
);

select tests.clear_authentication();
select is(
  (select name from public.property_unit where id = '00000000-0000-0000-0002-00000000000b'),
  'Unit B',
  'unit B unchanged after owner A and staff A tried to update it'
);
select is(
  (select nightly_price_cents from public.property_unit
    where id = '00000000-0000-0000-0002-0000000000aa'),
  12345,
  'the staff price update is stored'
);
select ok(
  (select updated_at > '2000-01-01 00:00:00+00' from public.property_unit
    where id = '00000000-0000-0000-0002-0000000000aa'),
  'updated_at advances on update'
);
select is(
  (select created_at from public.property_unit where id = '00000000-0000-0000-0002-0000000000aa'),
  '2000-01-01 00:00:00+00'::timestamptz,
  'created_at does not change on update'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select isnt_empty(
  $$delete from public.property_unit
    where id = '00000000-0000-0000-0002-00000000000a' returning id$$,
  'owner A can delete a unit of tenant A (and staff A could not before)'
);

-- Constraints, as postgres -------------------------------------------------------------------
select tests.clear_authentication();
select throws_ok(
  $$update public.property_unit set nightly_price_cents = -1
    where id = '00000000-0000-0000-0002-00000000000b'$$,
  '23514', null,
  'a negative price is refused'
);
select throws_ok(
  $$update public.property_unit set max_guests = 0
    where id = '00000000-0000-0000-0002-00000000000b'$$,
  '23514', null,
  'zero guests is refused'
);
select throws_ok(
  $$update public.property_unit set currency = 'eur'
    where id = '00000000-0000-0000-0002-00000000000b'$$,
  '23514', null,
  'a lowercase currency is refused'
);
select throws_ok(
  $$update public.property_unit set currency = 'EURO'
    where id = '00000000-0000-0000-0002-00000000000b'$$,
  '23514', null,
  'a four-letter currency is refused'
);
select throws_ok(
  $$update public.property_unit
    set ical_export_token = (select ical_export_token from public.property_unit
      where id = '00000000-0000-0000-0002-0000000000aa')
    where id = '00000000-0000-0000-0002-00000000000b'$$,
  '23505', null,
  'two units cannot share an iCal export token, even across tenants'
);

insert into public.property_unit
  (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
values
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
    'room', 'Generated token 1', 1, 0, 'EUR'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
    'room', 'Generated token 2', 1, 0, 'EUR');

select is(
  (select count(distinct ical_export_token)::int from public.property_unit
    where name like 'Generated token %'),
  2,
  'units inserted without a token get two different generated tokens'
);
select throws_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      'castle', 'Castle', 2, 100, 'EUR')$$,
  '23514', null,
  'an unknown unit type is refused'
);
select lives_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      'studio', 'Studio type', 2, 100, 'EUR')$$,
  'a studio unit is accepted'
);
select lives_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      'house', 'House type', 2, 100, 'EUR')$$,
  'a house unit is accepted'
);
select col_is_unique(
  'public', 'property_unit', array['tenant_id', 'id'],
  'property_unit (tenant_id, id) is unique, for future composite foreign keys'
);

select * from finish();
rollback;
