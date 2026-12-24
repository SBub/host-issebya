-- public.unit_busy_ranges (issue #95, D7): the busy ranges of a unit are merged across feeds
-- (overlapping and adjacent '[)' ranges become one), a gap keeps two ranges, every range is
-- clipped to the window, and the window must be 1 to 366 days.
begin;
select plan(8);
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

insert into public.ical_feed (id, tenant_id, property_unit_id, source, url, next_sync_at)
values ('00000000-0000-0000-0009-0000000000a2', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0002-00000000000a', 'booking', 'https://admin.booking.com/a2.ics',
  '2100-01-01 00:00:00+00');

-- Feed A [10, 14) and feed A2 [12, 16) overlap, A2 [16, 18) is adjacent: one range [10, 18).
-- Feed A [20, 22) after a gap stays its own range.
insert into public.blocked_date (
  tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-00000000000a', 'r1', tests.local_day(10), tests.local_day(14)),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-0000000000a2', 'r2', tests.local_day(12), tests.local_day(16)),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-0000000000a2', 'r3', tests.local_day(16), tests.local_day(18)),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-00000000000a', 'r4', tests.local_day(20), tests.local_day(22));

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select results_eq(
  $$select start_date, end_date from public.unit_busy_ranges(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(0), tests.local_day(60))$$,
  $$values (tests.local_day(10), tests.local_day(18)), (tests.local_day(20), tests.local_day(22))$$,
  'overlapping and adjacent ranges of two feeds merge; a gap keeps two ranges'
);
select results_eq(
  $$select start_date, end_date from public.unit_busy_ranges(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(12), tests.local_day(21))$$,
  $$values (tests.local_day(12), tests.local_day(18)), (tests.local_day(20), tests.local_day(21))$$,
  'ranges are clipped to the window'
);
select is_empty(
  $$select * from public.unit_busy_ranges(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(18), tests.local_day(20))$$,
  'a window between two ranges (from the first range''s end) is empty'
);
select results_eq(
  $$select start_date, end_date from public.unit_busy_ranges(
    '00000000-0000-0000-0002-00000000000a', '2030-01-01', '2030-02-01')$$,
  $$values ('2030-01-10'::date, '2030-01-12'::date)$$,
  'the seeded blocked date of unit A is returned in its window'
);
select throws_ok(
  $$select * from public.unit_busy_ranges(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(5), tests.local_day(5))$$,
  '22023', null,
  'an empty window raises 22023'
);
select throws_ok(
  $$select * from public.unit_busy_ranges(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(5), tests.local_day(4))$$,
  '22023', null,
  'a window ending before it starts raises 22023'
);
select throws_ok(
  $$select * from public.unit_busy_ranges(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(0), tests.local_day(367))$$,
  '22023', null,
  'a window of 367 days raises 22023'
);
select lives_ok(
  $$select * from public.unit_busy_ranges(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(0), tests.local_day(366))$$,
  'a window of 366 days is allowed'
);

select * from finish();
rollback;
