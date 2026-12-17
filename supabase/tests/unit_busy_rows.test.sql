-- private.unit_busy_rows (issue #128, D5): the single source of a unit's busy rows. It returns the
-- rows of the unit that overlap [p_from, p_to), and every busy read goes through it: a row added
-- there (as M4 adds bookings) shows up in check_availability, unit_busy_ranges and
-- public_busy_days alike.
begin;
select plan(9);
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

-- Unit A busy [10, 12) and [2, 5) (ends before the window below starts); unit B busy [10, 12).
insert into public.blocked_date (
  tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-00000000000a', 'rows-a', tests.local_day(10), tests.local_day(12)),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-00000000000a', 'rows-a-old', tests.local_day(2), tests.local_day(5)),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0002-00000000000b',
    '00000000-0000-0000-0009-00000000000b', 'rows-b', tests.local_day(10), tests.local_day(12));

-- The rows of the unit in the window ---------------------------------------------------------
select results_eq(
  $$select start_date, end_date from private.unit_busy_rows(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(0), tests.local_day(30))
    order by start_date$$,
  $$values (tests.local_day(2), tests.local_day(5)), (tests.local_day(10), tests.local_day(12))$$,
  'the rows of unit A in the window, never those of unit B'
);
select results_eq(
  $$select start_date, end_date from private.unit_busy_rows(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(5), tests.local_day(30))$$,
  $$values (tests.local_day(10), tests.local_day(12))$$,
  'a row ending on p_from is not returned (end_date > p_from)'
);
select is_empty(
  $$select * from private.unit_busy_rows(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(6), tests.local_day(10))$$,
  'a row starting on p_to is not returned (start_date < p_to)'
);

-- Privileges -----------------------------------------------------------------------------------
select ok(
  not pg_catalog.has_function_privilege(
    'authenticated', 'private.unit_busy_rows(uuid, date, date)', 'execute'),
  'authenticated cannot call the unchecked private.unit_busy_rows'
);
select ok(
  not pg_catalog.has_function_privilege(
    'anon', 'private.unit_busy_rows(uuid, date, date)', 'execute'),
  'anon cannot call the unchecked private.unit_busy_rows'
);

-- Single source: a row added only in unit_busy_rows reaches every reader ------------------------
-- The extra row [40, 43) for unit A stands for M4's booking rows.
create or replace function private.unit_busy_rows(p_unit_id uuid, p_from date, p_to date)
returns table (start_date date, end_date date)
language sql
stable
security definer
set search_path = ''
as $$
  select b.start_date, b.end_date
  from public.blocked_date b
  where b.property_unit_id = p_unit_id
    and b.start_date < p_to
    and b.end_date > p_from
  union all
  select x.start_date, x.end_date
  from (
    select tests.local_day(40) as start_date, tests.local_day(43) as end_date
  ) x
  where p_unit_id = '00000000-0000-0000-0002-00000000000a'
    and x.start_date < p_to
    and x.end_date > p_from;
$$;

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(41), tests.local_day(42)) -> 'available',
  'false'::jsonb,
  'check_availability sees a row added through unit_busy_rows'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(41), tests.local_day(42)) -> 'overlapping',
  pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'start_date', tests.local_day(40), 'end_date', tests.local_day(43))),
  'check_availability lists the added row as the overlapping run'
);
select results_eq(
  $$select start_date, end_date from public.unit_busy_ranges(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(30), tests.local_day(60))$$,
  $$values (tests.local_day(40), tests.local_day(43))$$,
  'unit_busy_ranges sees a row added through unit_busy_rows'
);

select tests.authenticate_as_anon();
select results_eq(
  $$select day from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
    tests.local_day(30), tests.local_day(60))$$,
  $$values (tests.local_day(40)), (tests.local_day(41)), (tests.local_day(42))$$,
  'public_busy_days sees a row added through unit_busy_rows, without the check-out day'
);

select * from finish();
rollback;
