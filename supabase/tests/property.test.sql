-- Tenant isolation for public.property: members (owners and staff) read and update their
-- tenant's properties, only owners insert and delete, nobody reaches or moves into another tenant.
begin;
select plan(23);
select tests.seed_two_tenants();

-- A second property of tenant A with no units, so moving it is refused by RLS and not by the
-- composite foreign key from property_unit.
insert into public.property (id, tenant_id, name, timezone) values
  ('00000000-0000-0000-0001-0000000000aa', '00000000-0000-0000-0000-00000000000a',
    'Empty property A', 'Europe/Lisbon');

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select id from public.property order by id$$,
  array['00000000-0000-0000-0001-00000000000a'::uuid, '00000000-0000-0000-0001-0000000000aa'::uuid],
  'owner A sees only the properties of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select id from public.property order by id$$,
  array['00000000-0000-0000-0001-00000000000a'::uuid, '00000000-0000-0000-0001-0000000000aa'::uuid],
  'staff A sees only the properties of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.property$$, 'a stranger sees no property');

select tests.authenticate_as_anon();
select is_empty($$select id from public.property$$, 'anon sees no property');

-- Inserts ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.property (tenant_id, name, timezone) values
    ('00000000-0000-0000-0000-00000000000b', 'Sneaky', 'Europe/Lisbon')$$,
  '42501', null,
  'owner A cannot insert a property into tenant B'
);
select lives_ok(
  $$insert into public.property (tenant_id, name, timezone) values
    ('00000000-0000-0000-0000-00000000000a', 'New property A', 'Europe/Lisbon')$$,
  'owner A can insert a property into tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select throws_ok(
  $$insert into public.property (tenant_id, name, timezone) values
    ('00000000-0000-0000-0000-00000000000a', 'Staff property', 'Europe/Lisbon')$$,
  '42501', null,
  'staff A cannot insert a property (owner only)'
);

-- Updates ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is_empty(
  $$update public.property set name = 'Hacked'
    where id = '00000000-0000-0000-0001-00000000000b' returning id$$,
  'owner A updating property B affects no row'
);
select throws_ok(
  $$update public.property set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where id = '00000000-0000-0000-0001-0000000000aa'$$,
  '42501', null,
  'owner A cannot move a property into tenant B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is_empty(
  $$select id from public.property where id = '00000000-0000-0000-0001-00000000000b'$$,
  'staff A cannot read property B by id'
);
select throws_ok(
  $$insert into public.property (tenant_id, name, timezone) values
    ('00000000-0000-0000-0000-00000000000b', 'Staff sneaky', 'Europe/Lisbon')$$,
  '42501', null,
  'staff A cannot insert a property into tenant B'
);
select is_empty(
  $$update public.property set name = 'Staff hack'
    where id = '00000000-0000-0000-0001-00000000000b' returning id$$,
  'staff A updating property B affects no row'
);
select isnt_empty(
  $$update public.property set name = 'Property A by staff'
    where id = '00000000-0000-0000-0001-00000000000a' returning id$$,
  'staff A can update a property of tenant A'
);

-- Deletes ------------------------------------------------------------------------------------
select is_empty(
  $$delete from public.property where id = '00000000-0000-0000-0001-00000000000a' returning id$$,
  'staff A cannot delete a property (owner only)'
);

select tests.clear_authentication();
select is(
  (select name from public.property where id = '00000000-0000-0000-0001-00000000000b'),
  'Property B',
  'property B unchanged after owner A and staff A tried to update it'
);
select is(
  (select name from public.property where id = '00000000-0000-0000-0001-00000000000a'),
  'Property A by staff',
  'property A carries the staff update and still exists after the staff delete'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select isnt_empty(
  $$delete from public.property where id = '00000000-0000-0000-0001-00000000000a' returning id$$,
  'owner A can delete a property of tenant A'
);

select tests.clear_authentication();
select is_empty(
  $$select id from public.property where id = '00000000-0000-0000-0001-00000000000a'$$,
  'property A is gone after the owner delete'
);
select is_empty(
  $$select id from public.property_unit where property_id = '00000000-0000-0000-0001-00000000000a'$$,
  'deleting a property deletes its units'
);

-- Constraints --------------------------------------------------------------------------------
select throws_ok(
  $$insert into public.property (tenant_id, name, timezone) values
    ('00000000-0000-0000-0000-00000000000a', 'Martian', 'Mars/Olympus')$$,
  '23514', null,
  'a timezone that is not an IANA name is refused'
);
select throws_ok(
  $$insert into public.property (tenant_id, name, timezone) values
    ('00000000-0000-0000-0000-00000000000a', 'Blank tz', '')$$,
  '23514', null,
  'an empty timezone is refused'
);
select throws_ok(
  $$insert into public.property (tenant_id, name, timezone) values
    ('00000000-0000-0000-0000-00000000000a', '   ', 'Europe/Lisbon')$$,
  '23514', null,
  'a blank property name is refused'
);
select col_is_unique(
  'public', 'property', array['tenant_id', 'id'],
  'property (tenant_id, id) is unique, the target of the composite foreign key'
);

select * from finish();
rollback;
