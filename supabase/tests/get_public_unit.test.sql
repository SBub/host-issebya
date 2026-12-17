-- public.get_public_unit: the public read path of a unit page returns ids, names, whether chat
-- is available, the public listing fields, the property's time zone and whether the unit has
-- calendar feeds and whether it has seasonal prices only (issues #26, #114, #127), to anon and to any logged-in user, and opens no table. It never returns the iCal token, hashes, embeddings, tenant_id or the
-- cancellation policy.
begin;
select plan(21);
select tests.seed_two_tenants();

select tests.authenticate_as_anon();
select results_eq(
  $$select * from public.get_public_unit('00000000-0000-0000-0002-00000000000a')$$,
  $$values ('00000000-0000-0000-0002-00000000000a'::uuid, 'Unit A'::text,
    '00000000-0000-0000-0001-00000000000a'::uuid, 'Property A'::text, false,
    'apartment'::text, null::text, 2, 10000, 'EUR'::text, null::time, null::time,
    '{}'::text[], null::text, 'Europe/Lisbon'::text, true, false)$$,
  'anon reads the ids, names and public fields of unit A, chat not available, and nothing else'
);
select is_empty(
  $$select * from public.get_public_unit('00000000-0000-0000-0002-0000000000ff')$$,
  'an unknown unit id returns no row'
);
select is_empty($$select id from public.property$$, 'anon still reads no property');
select is_empty($$select id from public.property_unit$$, 'anon still reads no property_unit');
select is_empty($$select id from public.tenant$$, 'anon still reads no tenant');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  $$select * from public.get_public_unit('00000000-0000-0000-0002-00000000000b')$$,
  $$values ('00000000-0000-0000-0002-00000000000b'::uuid, 'Unit B'::text,
    '00000000-0000-0000-0001-00000000000b'::uuid, 'Property B'::text, false,
    'apartment'::text, null::text, 4, 20000, 'EUR'::text, null::time, null::time,
    '{}'::text[], null::text, 'Europe/Lisbon'::text, true, false)$$,
  'a logged-in guest reads the same single row'
);

select tests.clear_authentication();
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000b';
update public.property_unit set chat_enabled = true
  where id = '00000000-0000-0000-0002-00000000000b';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select chat_available from public.get_public_unit('00000000-0000-0000-0002-00000000000b')),
  true,
  'chat_available is true for an enabled unit of a paid plan'
);
select is_empty(
  $$select id from public.property_unit$$,
  'a logged-in guest still reads no property_unit directly'
);

select tests.clear_authentication();
update public.property_unit
  set description = 'Bright flat.', check_in_time = '15:00', check_out_time = '11:00',
    amenities = array['Wi-Fi', 'Kitchen'], house_rules = 'No smoking.'
  where id = '00000000-0000-0000-0002-00000000000a';
select tests.authenticate_as_anon();
select results_eq(
  $$select description, check_in_time, check_out_time, amenities, house_rules
    from public.get_public_unit('00000000-0000-0000-0002-00000000000a')$$,
  $$values ('Bright flat.'::text, '15:00'::time, '11:00'::time,
    array['Wi-Fi', 'Kitchen']::text[], 'No smoking.'::text)$$,
  'anon reads the description, times, amenities and house rules once they are set'
);

-- Time zone and calendar feeds -----------------------------------------------------------------
select tests.clear_authentication();
update public.property set timezone = 'Pacific/Kiritimati'
  where id = '00000000-0000-0000-0001-00000000000a';
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values ('00000000-0000-0000-0002-0000000000a3', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A3', 2, 5000, 'EUR');
select tests.authenticate_as_anon();
select is(
  (select timezone from public.get_public_unit('00000000-0000-0000-0002-00000000000a')),
  'Pacific/Kiritimati',
  'anon reads the property''s time zone'
);
select is(
  (select has_calendar_feeds from public.get_public_unit('00000000-0000-0000-0002-00000000000a')),
  true,
  'has_calendar_feeds is true for a unit with a feed'
);
select is(
  (select has_calendar_feeds from public.get_public_unit('00000000-0000-0000-0002-0000000000a3')),
  false,
  'has_calendar_feeds is false for a unit without a feed'
);

-- Seasonal prices: one boolean, true only while a period has not ended -------------------------
select tests.clear_authentication();
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values ('00000000-0000-0000-0002-0000000000a4', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A4', 2, 5000, 'EUR');
insert into public.price_period (
  tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a', 'Future',
    current_date + 30, current_date + 40, 15000),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-0000000000a4', 'Past',
    current_date - 40, current_date - 30, 15000);
select tests.authenticate_as_anon();
select is(
  (select has_seasonal_prices from public.get_public_unit('00000000-0000-0000-0002-00000000000a')),
  true,
  'has_seasonal_prices is true for a unit with a future seasonal price'
);
select is(
  (select has_seasonal_prices from public.get_public_unit('00000000-0000-0000-0002-0000000000a3')),
  false,
  'has_seasonal_prices is false for a unit with no seasonal price'
);
select is(
  (select has_seasonal_prices from public.get_public_unit('00000000-0000-0000-0002-0000000000a4')),
  false,
  'has_seasonal_prices is false for a unit whose only seasonal price has ended'
);

select tests.clear_authentication();
select is(
  (select proargnames from pg_catalog.pg_proc where oid = 'public.get_public_unit(uuid)'::regprocedure),
  array[
    'unit_id', 'id', 'name', 'property_id', 'property_name', 'chat_available', 'type',
    'description', 'max_guests', 'nightly_price_cents', 'currency', 'check_in_time',
    'check_out_time', 'amenities', 'house_rules', 'timezone', 'has_calendar_feeds',
    'has_seasonal_prices'
  ],
  'the output columns are exactly the ids, names, chat_available, the public listing fields, timezone, has_calendar_feeds and has_seasonal_prices'
);
select is(
  (select proargmodes::text[] from pg_catalog.pg_proc where oid = 'public.get_public_unit(uuid)'::regprocedure),
  array['i', 't', 't', 't', 't', 't', 't', 't', 't', 't', 't', 't', 't', 't', 't', 't', 't', 't'],
  'one input argument and seventeen table columns'
);
select ok(
  not (
    (select proargnames from pg_catalog.pg_proc where oid = 'public.get_public_unit(uuid)'::regprocedure)
    && array[
      'ical_export_token', 'content_hash', 'embedded_hash', 'embedding', 'tenant_id',
      'cancellation_policy_type', 'cancellation_policy_text'
    ]
  ),
  'no output column is a secret, a hash, an embedding, tenant_id or the cancellation policy'
);
select ok(
  (select not (proallargtypes @> array['extensions.vector'::regtype::oid])
    from pg_catalog.pg_proc where oid = 'public.get_public_unit(uuid)'::regprocedure),
  'no output column is a vector'
);
select ok(
  (select prosecdef from pg_catalog.pg_proc where oid = 'public.get_public_unit(uuid)'::regprocedure),
  'get_public_unit is security definer'
);
select ok(
  (select 'search_path=""' = any(proconfig) from pg_catalog.pg_proc
    where oid = 'public.get_public_unit(uuid)'::regprocedure),
  'get_public_unit pins an empty search_path'
);

select * from finish();
rollback;
