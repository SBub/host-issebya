-- Host B against host A (issue #26): the other side of property.test.sql,
-- property_unit.test.sql and kb_document.test.sql, which test from tenant A's perspective. Owner
-- B cannot select, insert (naming A's tenant_id, or B's tenant_id with A's property_id or unit),
-- update or delete A's property, units or knowledge base entries. Staff A cannot delete any of
-- them; owner A can (positive control).
begin;
select plan(32);
select tests.seed_two_tenants();

-- Select -------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$select id from public.property where id = '00000000-0000-0000-0001-00000000000a'$$,
  'owner B cannot read property A by id'
);
select results_eq(
  $$select id from public.property$$,
  array['00000000-0000-0000-0001-00000000000b'::uuid],
  'owner B lists only property B'
);
select is_empty(
  $$select id from public.property_unit where id = '00000000-0000-0000-0002-00000000000a'$$,
  'owner B cannot read unit A by id'
);
select results_eq(
  $$select id from public.property_unit$$,
  array['00000000-0000-0000-0002-00000000000b'::uuid],
  'owner B lists only unit B'
);
select is_empty(
  $$select id from public.kb_document where id = '00000000-0000-0000-0006-00000000000a'$$,
  'owner B cannot read kb entry A by id'
);
select results_eq(
  $$select id from public.kb_document$$,
  array['00000000-0000-0000-0006-00000000000b'::uuid],
  'owner B lists only kb entry B'
);
select results_eq(
  $$select id from public.ical_feed$$,
  array['00000000-0000-0000-0009-00000000000b'::uuid],
  'owner B lists only feed B'
);
select results_eq(
  $$select id from public.blocked_date$$,
  array['00000000-0000-0000-000a-00000000000b'::uuid],
  'owner B lists only blocked date B'
);

-- Insert -------------------------------------------------------------------------------------
select throws_ok(
  $$insert into public.property (tenant_id, name, timezone)
    values ('00000000-0000-0000-0000-00000000000a', 'Sneaky', 'Europe/Lisbon')$$,
  '42501', null,
  'owner B cannot insert a property into tenant A'
);
select throws_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'room', 'Sneaky', 2, 100, 'EUR')$$,
  '42501', null,
  'owner B cannot insert a unit with tenant A and property A'
);
select throws_ok(
  $$insert into public.property_unit
      (tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000a',
      'room', 'Crossed B', 2, 100, 'EUR')$$,
  '23503', null,
  'owner B cannot insert a unit with tenant B into property A (composite foreign key)'
);
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, title, body)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'Sneaky', 'Body')$$,
  '42501', null,
  'owner B cannot insert a kb entry with tenant A'
);
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, title, body)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000a',
      'Crossed', 'Body')$$,
  '23503', null,
  'owner B cannot insert a kb entry with tenant B into property A'
);
select throws_ok(
  $$insert into public.kb_document (tenant_id, property_id, property_unit_id, title, body)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0001-00000000000b',
      '00000000-0000-0000-0002-00000000000a', 'Crossed unit', 'Body')$$,
  '23503', null,
  'owner B cannot insert a kb entry of property B scoped to unit A'
);

select tests.clear_authentication();
select is_empty(
  $$select id from public.property_unit where name = 'Crossed B'
    union all select id from public.kb_document where title in ('Crossed', 'Crossed unit')$$,
  'none of the refused inserts created a row'
);

-- Update -------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$update public.property set name = 'Hacked'
    where id = '00000000-0000-0000-0001-00000000000a' returning id$$,
  'owner B updates 0 rows of property A'
);
select is_empty(
  $$update public.property_unit set name = 'Hacked'
    where id = '00000000-0000-0000-0002-00000000000a' returning id$$,
  'owner B updates 0 rows of unit A'
);
select is_empty(
  $$update public.kb_document set body = 'Hacked'
    where id = '00000000-0000-0000-0006-00000000000a' returning id$$,
  'owner B updates 0 rows of kb entry A'
);

select tests.clear_authentication();
select is(
  (select name from public.property where id = '00000000-0000-0000-0001-00000000000a'),
  'Property A',
  'property A is unchanged'
);
select is(
  (select name from public.property_unit where id = '00000000-0000-0000-0002-00000000000a'),
  'Unit A',
  'unit A is unchanged'
);
select is(
  (select body from public.kb_document where id = '00000000-0000-0000-0006-00000000000a'),
  'The code is 1111.',
  'kb entry A is unchanged'
);

-- Delete -------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$delete from public.kb_document where id = '00000000-0000-0000-0006-00000000000a' returning id$$,
  'owner B deletes 0 kb entries of tenant A'
);
select is_empty(
  $$delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000a' returning id$$,
  'owner B deletes 0 units of tenant A'
);
select is_empty(
  $$delete from public.property where id = '00000000-0000-0000-0001-00000000000a' returning id$$,
  'owner B deletes 0 properties of tenant A'
);

-- Staff A cannot delete ----------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is_empty(
  $$delete from public.kb_document where id = '00000000-0000-0000-0006-00000000000a' returning id$$,
  'staff A deletes 0 kb entries'
);
select is_empty(
  $$delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000a' returning id$$,
  'staff A deletes 0 units'
);
select is_empty(
  $$delete from public.property where id = '00000000-0000-0000-0001-00000000000a' returning id$$,
  'staff A deletes 0 properties'
);

select tests.clear_authentication();
select results_eq(
  $$select
      (select count(*) from public.property where id = '00000000-0000-0000-0001-00000000000a'),
      (select count(*) from public.property_unit where id = '00000000-0000-0000-0002-00000000000a'),
      (select count(*) from public.kb_document where id = '00000000-0000-0000-0006-00000000000a')$$,
  $$values (1::bigint, 1::bigint, 1::bigint)$$,
  'property A, unit A and kb entry A still exist after the refused deletes'
);

-- Owner A can delete (positive control) ------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$delete from public.kb_document where id = '00000000-0000-0000-0006-00000000000a' returning id$$,
  array['00000000-0000-0000-0006-00000000000a'::uuid],
  'owner A deletes kb entry A'
);
select results_eq(
  $$delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000a' returning id$$,
  array['00000000-0000-0000-0002-00000000000a'::uuid],
  'owner A deletes unit A'
);

select tests.clear_authentication();
select is_empty(
  $$select id from public.property_unit where id = '00000000-0000-0000-0002-00000000000a'$$,
  'unit A is gone'
);
select isnt_empty(
  $$select id from public.property_unit where id = '00000000-0000-0000-0002-00000000000b'$$,
  'unit B is untouched by owner A''s delete'
);

select * from finish();
rollback;
