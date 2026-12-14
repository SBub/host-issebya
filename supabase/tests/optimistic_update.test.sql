-- Optimistic locking (issue #26): property gets updated_at plus the moddatetime trigger, and a
-- versioned update (`where id = $id and updated_at = $loaded`) on property, property_unit and
-- kb_document wins once; a second update from the same loaded version changes nothing. A
-- millisecond-truncated version (what a JavaScript Date round trip produces) never matches.
begin;
select plan(18);
select tests.seed_two_tenants();

select has_column('public', 'property', 'updated_at', 'property has updated_at');
select col_not_null('public', 'property', 'updated_at', 'property.updated_at is not null');
select has_trigger(
  'public', 'property', 'property_set_updated_at', 'property has the updated_at trigger'
);

-- Rows with an old version carrying microseconds on purpose.
insert into public.property (id, tenant_id, name, timezone, created_at, updated_at)
values ('00000000-0000-0000-0001-0000000000a9', '00000000-0000-0000-0000-00000000000a',
  'Versioned property', 'Europe/Lisbon', '2000-01-01 00:00:00+00', '2000-01-01 00:00:00.123456+00');
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency, updated_at
) values ('00000000-0000-0000-0002-0000000000a9', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-0000000000a9', 'room', 'Versioned unit', 2, 100, 'EUR',
  '2000-01-01 00:00:00.123456+00');
insert into public.kb_document (id, tenant_id, property_id, title, body, updated_at)
values ('00000000-0000-0000-0006-0000000000a9', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-0000000000a9', 'Versioned entry', 'Body',
  '2000-01-01 00:00:00.123456+00');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');

-- A millisecond-truncated version matches nothing.
select is_empty(
  $$update public.property set name = 'Truncated'
    where id = '00000000-0000-0000-0001-0000000000a9'
      and updated_at = '2000-01-01 00:00:00.123+00' returning id$$,
  'a millisecond-truncated version matches no property row'
);
select is_empty(
  $$update public.property_unit set name = 'Truncated'
    where id = '00000000-0000-0000-0002-0000000000a9'
      and updated_at = '2000-01-01 00:00:00.123+00' returning id$$,
  'a millisecond-truncated version matches no unit row'
);
select is_empty(
  $$update public.kb_document set title = 'Truncated'
    where id = '00000000-0000-0000-0006-0000000000a9'
      and updated_at = '2000-01-01 00:00:00.123+00' returning id$$,
  'a millisecond-truncated version matches no kb row'
);

-- property: first versioned update wins, the second from the same version changes nothing.
select results_eq(
  $$update public.property set name = 'First save'
    where id = '00000000-0000-0000-0001-0000000000a9'
      and updated_at = '2000-01-01 00:00:00.123456+00' returning id$$,
  array['00000000-0000-0000-0001-0000000000a9'::uuid],
  'staff A: the first versioned property update returns the row'
);
select is_empty(
  $$update public.property set name = 'Second save'
    where id = '00000000-0000-0000-0001-0000000000a9'
      and updated_at = '2000-01-01 00:00:00.123456+00' returning id$$,
  'staff A: the second versioned property update from the same version returns no row'
);

-- property_unit
select results_eq(
  $$update public.property_unit set name = 'First save'
    where id = '00000000-0000-0000-0002-0000000000a9'
      and updated_at = '2000-01-01 00:00:00.123456+00' returning id$$,
  array['00000000-0000-0000-0002-0000000000a9'::uuid],
  'staff A: the first versioned unit update returns the row'
);
select is_empty(
  $$update public.property_unit set name = 'Second save'
    where id = '00000000-0000-0000-0002-0000000000a9'
      and updated_at = '2000-01-01 00:00:00.123456+00' returning id$$,
  'staff A: the second versioned unit update from the same version returns no row'
);

-- kb_document
select results_eq(
  $$update public.kb_document set title = 'First save'
    where id = '00000000-0000-0000-0006-0000000000a9'
      and updated_at = '2000-01-01 00:00:00.123456+00' returning id$$,
  array['00000000-0000-0000-0006-0000000000a9'::uuid],
  'staff A: the first versioned kb update returns the row'
);
select is_empty(
  $$update public.kb_document set title = 'Second save'
    where id = '00000000-0000-0000-0006-0000000000a9'
      and updated_at = '2000-01-01 00:00:00.123456+00' returning id$$,
  'staff A: the second versioned kb update from the same version returns no row'
);

select tests.clear_authentication();
select is(
  (select name from public.property where id = '00000000-0000-0000-0001-0000000000a9'),
  'First save',
  'the property keeps the first save'
);
select is(
  (select name from public.property_unit where id = '00000000-0000-0000-0002-0000000000a9'),
  'First save',
  'the unit keeps the first save'
);
select is(
  (select title from public.kb_document where id = '00000000-0000-0000-0006-0000000000a9'),
  'First save',
  'the kb entry keeps the first save'
);
select ok(
  (select updated_at > '2000-01-01 00:00:00.123456+00' from public.property
    where id = '00000000-0000-0000-0001-0000000000a9'),
  'property.updated_at advanced on update'
);
select ok(
  (select updated_at > '2000-01-01 00:00:00.123456+00' from public.property_unit
    where id = '00000000-0000-0000-0002-0000000000a9')
  and (select updated_at > '2000-01-01 00:00:00.123456+00' from public.kb_document
    where id = '00000000-0000-0000-0006-0000000000a9'),
  'property_unit.updated_at and kb_document.updated_at advanced on update'
);
select is(
  (select created_at from public.property where id = '00000000-0000-0000-0001-0000000000a9'),
  '2000-01-01 00:00:00+00'::timestamptz,
  'property.created_at does not change on update'
);

select * from finish();
rollback;
