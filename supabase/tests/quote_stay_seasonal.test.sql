-- public.quote_stay with seasonal prices (issue #96, D5): each night at the price of the period
-- containing it, otherwise the unit's nightly price, and each nightly row names the period that
-- applied (null for the base price). Periods are [start_date, end_date): a stay ending on a season's
-- start date has no seasonal night, a stay starting on its end date is at the base price.
begin;
select plan(10);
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

-- Unit A: 10000 cents per night. Christmas [day 20, day 25) at 14000.
insert into public.price_period
  (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a', 'Christmas',
    tests.local_day(20), tests.local_day(25), 14000);
-- Unit B has a period on the same days; it never affects unit A.
insert into public.price_period
  (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
values
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0002-00000000000b', 'B season',
    tests.local_day(0), tests.local_day(100), 99900);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(18), tests.local_day(21), 2),
  pg_catalog.jsonb_build_object(
    'nights', 3,
    'nightly', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(18), 'price_cents', 10000, 'period', null),
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(19), 'price_cents', 10000, 'period', null),
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(20), 'price_cents', 14000, 'period', 'Christmas')
    ),
    'total_cents', 34000,
    'currency', 'EUR'
  ),
  'a stay across the season start: two base nights and one Christmas night'
);

select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(21), tests.local_day(23), 2),
  pg_catalog.jsonb_build_object(
    'nights', 2,
    'nightly', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(21), 'price_cents', 14000, 'period', 'Christmas'),
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(22), 'price_cents', 14000, 'period', 'Christmas')
    ),
    'total_cents', 28000,
    'currency', 'EUR'
  ),
  'a stay inside the season: every night at the season price'
);

select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(17), tests.local_day(20), 2),
  pg_catalog.jsonb_build_object(
    'nights', 3,
    'nightly', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(17), 'price_cents', 10000, 'period', null),
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(18), 'price_cents', 10000, 'period', null),
      pg_catalog.jsonb_build_object(
        'date', tests.local_day(19), 'price_cents', 10000, 'period', null)
    ),
    'total_cents', 30000,
    'currency', 'EUR'
  ),
  'a stay ending on the season start date has no seasonal night'
);

select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(25), tests.local_day(27), 2) -> 'total_cents',
  '20000'::jsonb,
  'a stay starting on the season end date is at the base price (exclusive end)'
);

-- Back to back and free nights ---------------------------------------------------------------
select tests.clear_authentication();
insert into public.price_period
  (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a', 'New Year',
    tests.local_day(25), tests.local_day(27), 20000),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a', 'Free',
    tests.local_day(40), tests.local_day(42), 0);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select is(
  (select pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_array(n ->> 'price_cents', n ->> 'period') order by n ->> 'date')
    from pg_catalog.jsonb_array_elements(
      public.quote_stay('00000000-0000-0000-0002-00000000000a',
        tests.local_day(24), tests.local_day(26), 2) -> 'nightly') as n),
  '[["14000", "Christmas"], ["20000", "New Year"]]'::jsonb,
  'two back-to-back periods inside one stay each price their own nights'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(24), tests.local_day(26), 2) -> 'total_cents',
  '34000'::jsonb,
  'the total adds the nights of both periods'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(39), tests.local_day(42), 2) -> 'total_cents',
  '10000'::jsonb,
  'a period at price 0 gives free nights (no fallback to the base price on 0)'
);

-- Agent token and isolation ------------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(18), tests.local_day(21), 2) -> 'total_cents',
  '34000'::jsonb,
  'the agent token of conversation A gets the seasonal price without reading price_period'
);
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(12), 2) -> 'total_cents',
  '20000'::jsonb,
  'unit B''s period on the same days never affects unit A'
);

-- 365 nights with seasonal nights still sum in bigint.
select tests.clear_authentication();
update public.property_unit set nightly_price_cents = 2000000000
  where id = '00000000-0000-0000-0002-00000000000a';
update public.price_period set nightly_price_cents = 2000000000
  where property_unit_id = '00000000-0000-0000-0002-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(0), tests.local_day(365), 1) -> 'total_cents',
  '730000000000'::jsonb,
  '365 nights at the largest price with periods do not overflow'
);

select * from finish();
rollback;
