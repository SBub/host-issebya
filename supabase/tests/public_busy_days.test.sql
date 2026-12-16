-- public.public_busy_days and public.public_calendar_synced_at (issue #95, D7): the public unit
-- page reads the busy days of any unit as anon, dates only (no id, source, UID or URL), the
-- check-out day stays free, the window is at most 186 days, and the sync time follows the
-- oldest-success rule.
begin;
select plan(15);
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

-- Unit A busy [5, 8) and [7, 9) (overlapping, one feed) and [20, 21).
insert into public.blocked_date (
  tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-00000000000a', 'uid-secret-1', tests.local_day(5),
    tests.local_day(8)),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-00000000000a', 'uid-secret-2', tests.local_day(7),
    tests.local_day(9)),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-00000000000a', 'uid-secret-3', tests.local_day(20),
    tests.local_day(21));

-- Unit A4 without feeds.
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values ('00000000-0000-0000-0002-0000000000a4', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A4', 2, 5000, 'EUR');

select tests.authenticate_as_anon();
select results_eq(
  $$select day from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
    tests.local_day(0), tests.local_day(30))$$,
  $$values (tests.local_day(5)), (tests.local_day(6)), (tests.local_day(7)), (tests.local_day(8)),
    (tests.local_day(20))$$,
  'anon gets each busy day once, without the check-out days'
);
select results_eq(
  $$select k from (select * from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
      tests.local_day(0), tests.local_day(30))) r,
    pg_catalog.jsonb_object_keys(pg_catalog.to_jsonb(r)) k
    group by k$$,
  $$values ('day'::text)$$,
  'the only column is day'
);
select is(
  (select pg_catalog.pg_typeof(r.day)::text
    from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
      tests.local_day(0), tests.local_day(30)) r limit 1),
  'date',
  'day is a date'
);
select ok(
  (select pg_catalog.string_agg(pg_catalog.to_jsonb(r)::text, ' ')
    from (select * from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
      tests.local_day(0), tests.local_day(30))) r)
    !~ '(uid-secret|airbnb|secret-a|0009-00000000000a|0002-00000000000a|000a-)',
  'no UID, source, URL, feed id, unit id or blocked date id appears'
);
select results_eq(
  $$select day from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
    tests.local_day(6), tests.local_day(8))$$,
  $$values (tests.local_day(6)), (tests.local_day(7))$$,
  'busy days are clipped to the window'
);
select is_empty(
  $$select day from public.public_busy_days('00000000-0000-0000-0002-0000000000ff',
    tests.local_day(0), tests.local_day(30))$$,
  'an unknown unit returns no rows'
);
select lives_ok(
  $$select day from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
    tests.local_day(0), tests.local_day(186))$$,
  'a window of 186 days is allowed'
);
select throws_ok(
  $$select day from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
    tests.local_day(0), tests.local_day(187))$$,
  '22023', null,
  'a window of 187 days raises 22023'
);
select throws_ok(
  $$select day from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
    tests.local_day(3), tests.local_day(3))$$,
  '22023', null,
  'an empty window raises 22023'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select results_eq(
  $$select day from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
    tests.local_day(19), tests.local_day(22))$$,
  $$values (tests.local_day(20))$$,
  'a logged-in user of another tenant reads the public busy days too'
);

-- public_calendar_synced_at ------------------------------------------------------------------
select tests.authenticate_as_anon();
select is(
  public.public_calendar_synced_at('00000000-0000-0000-0002-00000000000a'),
  null,
  'null while the only feed never succeeded'
);
select is(
  public.public_calendar_synced_at('00000000-0000-0000-0002-0000000000a4'),
  null,
  'null for a unit without feeds'
);

select tests.clear_authentication();
update public.ical_feed set last_success_at = '2026-12-16 08:00:00+00'
  where id = '00000000-0000-0000-0009-00000000000a';
select tests.authenticate_as_anon();
select is(
  public.public_calendar_synced_at('00000000-0000-0000-0002-00000000000a'),
  '2026-12-16 08:00:00+00'::timestamptz,
  'the success time of the only feed'
);

select tests.clear_authentication();
insert into public.ical_feed (
  id, tenant_id, property_unit_id, source, url, next_sync_at, last_success_at
) values ('00000000-0000-0000-0009-0000000000a2', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0002-00000000000a', 'booking', 'https://admin.booking.com/a2.ics',
  '2100-01-01 00:00:00+00', '2026-12-16 05:00:00+00');
select tests.authenticate_as_anon();
select is(
  public.public_calendar_synced_at('00000000-0000-0000-0002-00000000000a'),
  '2026-12-16 05:00:00+00'::timestamptz,
  'the oldest success of two feeds'
);

select tests.clear_authentication();
update public.ical_feed set last_success_at = null
  where id = '00000000-0000-0000-0009-0000000000a2';
select tests.authenticate_as_anon();
select is(
  public.public_calendar_synced_at('00000000-0000-0000-0002-00000000000a'),
  null,
  'null when one of two feeds never succeeded'
);

select * from finish();
rollback;
