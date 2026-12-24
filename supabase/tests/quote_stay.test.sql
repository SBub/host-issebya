-- public.quote_stay (issue #95, D5): one row per night at the unit's price, the total in integer
-- cents and the unit's currency, and the error codes in order (date errors before guest errors).
begin;
select plan(17);
select tests.seed_two_tenants();

-- A day relative to today in Europe/Lisbon, the seeded properties' time zone.
create function tests.local_day(p_offset integer)
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'Europe/Lisbon')::date + p_offset;
$$;

-- Unit A: 10000 cents per night, EUR, at most 2 guests.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2),
  pg_catalog.jsonb_build_object(
    'nights', 3,
    'nightly', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(10), 'price_cents', 10000, 'period', null),
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(11), 'price_cents', 10000, 'period', null),
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(12), 'price_cents', 10000, 'period', null)
    ),
    'total_cents', 30000,
    'currency', 'EUR'
  ),
  'three nights: three nightly rows, the total in cents and the currency'
);
select is(
  pg_catalog.jsonb_typeof(public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2) -> 'total_cents'),
  'number',
  'total_cents is a JSON number'
);
select unalike(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2) ->> 'total_cents',
  '%.%',
  'total_cents has no decimals'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(11), 1) -> 'nights',
  '1'::jsonb,
  'a one-night stay is one night'
);
select ok(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2) ? 'total_cents',
  'guests equal to max_guests are allowed'
);

-- Totals --------------------------------------------------------------------------------------
select tests.clear_authentication();
update public.property_unit set nightly_price_cents = 33333
  where id = '00000000-0000-0000-0002-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2) -> 'total_cents',
  '99999'::jsonb,
  '3 nights at 33333 cents is exactly 99999 cents'
);

select tests.clear_authentication();
update public.property_unit set nightly_price_cents = 0
  where id = '00000000-0000-0000-0002-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2) -> 'total_cents',
  '0'::jsonb,
  'a free night totals 0'
);

select tests.clear_authentication();
update public.property_unit set nightly_price_cents = 2000000000
  where id = '00000000-0000-0000-0002-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(0), tests.local_day(365), 1) -> 'total_cents',
  '730000000000'::jsonb,
  '365 nights at the largest price do not overflow'
);

-- Error codes ---------------------------------------------------------------------------------
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 3),
  '{"error": "too_many_guests"}'::jsonb,
  'one guest above max_guests is too_many_guests'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 0),
  '{"error": "invalid_guests"}'::jsonb,
  '0 guests is invalid_guests'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), null),
  '{"error": "invalid_guests"}'::jsonb,
  'no guest count is invalid_guests'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(10), 2),
  '{"error": "check_out_not_after_check_in"}'::jsonb,
  'check-out on the check-in day is check_out_not_after_check_in'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(-1), tests.local_day(2), 2),
  '{"error": "in_the_past"}'::jsonb,
  'a check-in yesterday is in_the_past'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(300), tests.local_day(366), 2),
  '{"error": "too_far_ahead"}'::jsonb,
  'a check-out 366 days ahead is too_far_ahead'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a', tests.local_day(1), null, 2),
  '{"error": "invalid_dates"}'::jsonb,
  'a missing date is invalid_dates'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(10), 99),
  '{"error": "check_out_not_after_check_in"}'::jsonb,
  'a date error comes before a guest error'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(-3), tests.local_day(2), 0),
  '{"error": "in_the_past"}'::jsonb,
  'in_the_past comes before invalid_guests'
);

select * from finish();
rollback;
