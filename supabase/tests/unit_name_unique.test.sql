-- UNIQUE property_unit (property_id, name) (issue #26): one unit name per property, the same name
-- allowed in another property. The constraint name is pinned because the web matches it on 23505
-- (apps/web/src/lib/db-errors.ts).
begin;
select plan(6);
select tests.seed_two_tenants();

select col_is_unique(
  'public', 'property_unit', array['property_id', 'name'],
  'property_unit (property_id, name) is unique'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'room', 'Unit A', 2, 100, 'EUR')$$,
  '23505', 'duplicate key value violates unique constraint "property_unit_property_id_name_key"',
  'a second "Unit A" in property A is refused by property_unit_property_id_name_key'
);

-- A fixed id is not in the member INSERT grant (issue #217), so the fixture unit is inserted as
-- postgres.
select tests.clear_authentication();
insert into public.property_unit
  (id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
values ('00000000-0000-0000-0002-0000000000a3', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Other A', 2, 100, 'EUR');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$update public.property_unit set name = 'Unit A'
    where id = '00000000-0000-0000-0002-0000000000a3'$$,
  '23505', null,
  'renaming another unit of property A to "Unit A" is refused'
);

insert into public.property (id, tenant_id, name, timezone)
values ('00000000-0000-0000-0001-0000000000a2', '00000000-0000-0000-0000-00000000000a',
  'Property A2', 'Europe/Lisbon');
select lives_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-0000000000a2',
      'room', 'Unit A', 2, 100, 'EUR')$$,
  'a second property of tenant A may also have a "Unit A"'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select lives_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      'room', 'Unit A', 2, 100, 'EUR')$$,
  'owner B may name a unit of property B "Unit A"'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.property_unit where name = 'Unit A'),
  3,
  'three "Unit A" exist, one per property'
);

select * from finish();
rollback;
