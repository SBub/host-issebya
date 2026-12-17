-- public.price_period (issue #96, D2, D5): schema and checks, the no-overlap exclusion constraint
-- (back-to-back allowed, the constraint name pinned for the web app), RLS for members only, tenant
-- isolation, column privileges and the cascade from the unit.
begin;
select plan(41);
select tests.seed_two_tenants();

-- Schema -------------------------------------------------------------------------------------
select has_table('public', 'price_period', 'table price_period exists');
select col_not_null('public', 'price_period', 'tenant_id', 'tenant_id is required');
select col_not_null('public', 'price_period', 'property_unit_id', 'property_unit_id is required');
select col_not_null('public', 'price_period', 'name', 'name is required');
select col_not_null('public', 'price_period', 'start_date', 'start_date is required');
select col_not_null('public', 'price_period', 'end_date', 'end_date is required');
select col_not_null(
  'public', 'price_period', 'nightly_price_cents', 'nightly_price_cents is required'
);

-- Checks, as owner A -------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'Empty', '2030-07-01', '2030-07-01', 14000)$$,
  '23514', null,
  'an end date equal to the start date is refused'
);
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'Reversed', '2030-07-10', '2030-07-01', 14000)$$,
  '23514', null,
  'an end date before the start date is refused'
);
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'Negative', '2030-07-01', '2030-07-10', -1)$$,
  '23514', null,
  'a negative price is refused'
);
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '   ', '2030-07-01', '2030-07-10', 14000)$$,
  '23514', null,
  'a blank name is refused'
);
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      repeat('a', 101), '2030-07-01', '2030-07-10', 14000)$$,
  '23514', null,
  'a name of 101 characters is refused'
);
select lives_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0002-00000000000a', 'Free week', '2030-03-01', '2030-03-08', 0)$$,
  'a price of 0 is allowed'
);

-- No overlap ---------------------------------------------------------------------------------
select lives_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0002-00000000000a', 'Summer', '2030-07-01', '2030-08-01', 14000)$$,
  'owner A adds Summer to unit A'
);
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'Late June', '2030-06-25', '2030-07-02', 12000)$$,
  '23P01', null,
  'a period overlapping Summer by one night is refused'
);
select throws_like(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'Late June', '2030-06-25', '2030-07-02', 12000)$$,
  '%"price_period_no_overlap"%',
  'the error names price_period_no_overlap (the web app matches it)'
);
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'Peak', '2030-07-15', '2030-07-20', 18000)$$,
  '23P01', null,
  'a period fully inside Summer is refused'
);
select lives_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0002-00000000000a', 'September', '2030-08-01', '2030-09-01', 12000),
      ('00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0002-00000000000a', 'June', '2030-06-01', '2030-07-01', 11000)$$,
  'periods back to back with Summer on both sides are allowed'
);
select throws_ok(
  $$update public.price_period set start_date = '2030-07-31'
    where name = 'September' and property_unit_id = '00000000-0000-0000-0002-00000000000a'$$,
  '23P01', null,
  'an edit that moves a period onto another is refused'
);

select tests.clear_authentication();
select lives_ok(
  $$insert into public.property_unit (
      id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
    ) values ('00000000-0000-0000-0002-0000000000a3', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A3', 2, 100, 'EUR')$$,
  'unit A3 is created'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select lives_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-0000000000a3',
      'Summer', '2030-07-01', '2030-08-01', 9000)$$,
  'the same dates on another unit are allowed'
);

-- RLS: members -------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  (select count(*)::integer from public.price_period
    where property_unit_id = '00000000-0000-0000-0002-00000000000a'),
  4,
  'staff A sees the periods of unit A'
);
select lives_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0002-00000000000a', 'Christmas', '2030-12-20', '2030-12-27', 16000)$$,
  'staff A adds a period'
);
select results_eq(
  $$update public.price_period set nightly_price_cents = 17000, name = 'Christmas week'
    where name = 'Christmas' returning nightly_price_cents$$,
  array[17000],
  'staff A edits a period'
);
select results_eq(
  $$delete from public.price_period where name = 'Christmas week'
    returning name$$,
  array['Christmas week'],
  'staff A deletes a period'
);
select throws_ok(
  $$update public.price_period set property_unit_id = '00000000-0000-0000-0002-0000000000a3'
    where name = 'Summer' and property_unit_id = '00000000-0000-0000-0002-00000000000a'$$,
  '42501', null,
  'property_unit_id is not updatable'
);
select throws_ok(
  $$update public.price_period set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where name = 'Summer' and property_unit_id = '00000000-0000-0000-0002-00000000000a'$$,
  '42501', null,
  'a member cannot update tenant_id (no column privilege)'
);

-- Isolation ----------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$select id from public.price_period
    where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  'owner B sees no period of tenant A'
);
select is_empty(
  $$update public.price_period set nightly_price_cents = 1
    where name = 'Summer' and property_unit_id = '00000000-0000-0000-0002-00000000000a'
    returning id$$,
  'an update by owner B affects no period of tenant A'
);
select is_empty(
  $$delete from public.price_period
    where name = 'Summer' and property_unit_id = '00000000-0000-0000-0002-00000000000a'
    returning id$$,
  'a delete by owner B affects no period of tenant A'
);
select lives_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0002-00000000000b',
      'Summer', '2030-07-01', '2030-08-01', 25000)$$,
  'owner B adds the same dates on unit B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0002-00000000000b',
      'Sneaky', '2031-01-01', '2031-01-05', 1)$$,
  '42501', null,
  'owner A cannot add a period to tenant B'
);
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000b',
      'Crossed', '2031-01-01', '2031-01-05', 1)$$,
  '23503', null,
  'owner A cannot add a period of tenant A on unit B (composite foreign key)'
);
select results_eq(
  $$select name from public.price_period
    where property_unit_id = '00000000-0000-0000-0002-00000000000a' order by start_date$$,
  array['Free week', 'June', 'Summer', 'September'],
  'owner A sees the periods of unit A, unchanged by owner B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.price_period$$, 'a stranger sees no period');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty($$select id from public.price_period$$, 'guest X sees no period');

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is_empty(
  $$select id from public.price_period$$,
  'the agent token of conversation A reads no period directly'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select is_empty($$select id from public.price_period$$, 'the tenant agent token reads no period');

select tests.authenticate_as_anon();
select throws_ok(
  $$select id from public.price_period$$,
  '42501', null,
  'anon has no privilege on price_period'
);

-- As postgres --------------------------------------------------------------------------------
select tests.clear_authentication();
select throws_ok(
  $$update public.price_period set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where name = 'Summer' and property_unit_id = '00000000-0000-0000-0002-00000000000a'$$,
  '42501', 'tenant_id is immutable',
  'tenant_id cannot change, even for the database owner (immutability trigger)'
);
delete from public.property_unit where id = '00000000-0000-0000-0002-0000000000a3';
select is_empty(
  $$select id from public.price_period
    where property_unit_id = '00000000-0000-0000-0002-0000000000a3'$$,
  'deleting a unit deletes its periods'
);

select * from finish();
rollback;
