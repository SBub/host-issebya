-- price_period.currency and the seasonal currency lock (issue #151, follow-up of #127, D2): the
-- column is the unit's currency (set on insert, never by clients), a unique key on property_unit
-- is the target of the composite foreign key price_period_unit_currency_fkey, and the database
-- refuses a unit currency change while the unit has a season (23503, the constraint name pinned
-- for the web app). Same-currency edits, a change with no seasons and the cascade still work.
begin;
select plan(18);
select tests.seed_two_tenants();

-- Schema -------------------------------------------------------------------------------------
select has_column('public', 'price_period', 'currency', 'price_period has a currency column');
select col_not_null('public', 'price_period', 'currency', 'currency is required');
select col_is_unique(
  'public', 'property_unit', array['tenant_id', 'id', 'currency'],
  'property_unit has a unique key (tenant_id, id, currency)'
);
select fk_ok(
  'public', 'price_period', array['tenant_id', 'property_unit_id', 'currency'],
  'public', 'property_unit', array['tenant_id', 'id', 'currency'],
  'price_period (tenant_id, property_unit_id, currency) references property_unit'
);
select results_eq(
  $$select confupdtype::text, confdeltype::text from pg_catalog.pg_constraint
    where conname = 'price_period_unit_currency_fkey'
      and conrelid = 'public.price_period'::regclass$$,
  $$values ('r'::text, 'c'::text)$$,
  'price_period_unit_currency_fkey is ON UPDATE RESTRICT, ON DELETE CASCADE'
);

-- The trigger fills currency, as owner A -----------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select lives_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0002-00000000000a', 'Summer', '2030-07-01', '2030-08-01', 14000)$$,
  'owner A adds a season without a currency'
);
select is(
  (select currency from public.price_period
    where property_unit_id = '00000000-0000-0000-0002-00000000000a' and name = 'Summer'),
  'EUR',
  'the season gets the currency of its unit'
);
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents, currency)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      'Dollars', '2030-09-01', '2030-09-10', 14000, 'USD')$$,
  '42501', null,
  'a client cannot send a currency (no column privilege)'
);
select throws_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000b',
      'Crossed', '2031-01-01', '2031-01-05', 1)$$,
  '23503', null,
  'a season of tenant A on unit B is still refused with 23503'
);

-- The refusal --------------------------------------------------------------------------------
select throws_ok(
  $$update public.property_unit set currency = 'USD'
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  '23503', null,
  'a unit currency change is refused while the unit has a season'
);
select throws_like(
  $$update public.property_unit set currency = 'USD'
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  '%"price_period_unit_currency_fkey"%',
  'the error names price_period_unit_currency_fkey (the web app matches it)'
);
select is(
  (select currency from public.property_unit where id = '00000000-0000-0000-0002-00000000000a'),
  'EUR',
  'the unit is still in EUR'
);

-- Allowed ------------------------------------------------------------------------------------
select results_eq(
  $$update public.property_unit set name = 'Unit A renamed'
    where id = '00000000-0000-0000-0002-00000000000a' returning name$$,
  array['Unit A renamed'],
  'an edit that keeps the currency succeeds while the unit has a season'
);
select lives_ok(
  $$update public.property_unit set currency = 'EUR'
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  'setting the same currency succeeds while the unit has a season'
);
select lives_ok(
  $$delete from public.price_period where property_unit_id = '00000000-0000-0000-0002-00000000000a'$$,
  'owner A deletes the unit''s seasons'
);
select results_eq(
  $$update public.property_unit set currency = 'USD'
    where id = '00000000-0000-0000-0002-00000000000a' returning currency$$,
  array['USD'],
  'with no seasons the currency change succeeds'
);
select lives_ok(
  $$insert into public.price_period
      (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
    values ('00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0002-00000000000a', 'Winter', '2030-12-01', '2031-01-01', 9000)$$,
  'owner A adds a season in the new currency'
);

-- The cascade, as postgres -------------------------------------------------------------------
select tests.clear_authentication();
delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000a';
select is_empty(
  $$select id from public.price_period
    where property_unit_id = '00000000-0000-0000-0002-00000000000a'$$,
  'deleting a unit with seasons still removes its seasons'
);

select * from finish();
rollback;
