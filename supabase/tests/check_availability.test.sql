-- public.check_availability (issue #95, D5, D7): '[)' boundaries (back-to-back stays are free),
-- overlap detection with the overlapping ranges as whole merged busy runs (not clipped to the stay,
-- so end_date is the first free day, issue #114), calendar_synced_at and
-- feed_count, the error codes of a requested stay, and "today" in the property's time zone.
begin;
select plan(25);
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

-- Unit A is busy [10, 14).
insert into public.blocked_date (
  tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0009-00000000000a', 'stay', tests.local_day(10), tests.local_day(14));

-- Unit A is also busy [20, 24) and [24, 27): two adjacent blocks, one busy run [20, 27).
insert into public.blocked_date (
  tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0009-00000000000a', 'chain-1', tests.local_day(20), tests.local_day(24)),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0009-00000000000a', 'chain-2', tests.local_day(24), tests.local_day(27));

-- Unit A is also busy [2, 4), a row that ends long before the stays below.
insert into public.blocked_date (
  tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0009-00000000000a', 'early', tests.local_day(2), tests.local_day(4));

-- Unit A3 of tenant A has no feed.
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values ('00000000-0000-0000-0002-0000000000a3', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A3', 2, 5000, 'EUR');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

-- Overlap and boundaries ----------------------------------------------------------------------
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(11), tests.local_day(13)) -> 'available',
  'false'::jsonb,
  'a stay inside the busy range is not available'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(9), tests.local_day(12)) -> 'overlapping',
  pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'start_date', tests.local_day(10), 'end_date', tests.local_day(14))),
  'the overlapping range is the whole merged busy run, not clipped'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(11), tests.local_day(12)) -> 'overlapping',
  pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'start_date', tests.local_day(10), 'end_date', tests.local_day(14))),
  'a stay inside a busy run that continues past it lists the run, end_date is the first free day'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(21), tests.local_day(22)) -> 'overlapping',
  pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'start_date', tests.local_day(20), 'end_date', tests.local_day(27))),
  'adjacent blocks past the stay merge into one run ending on the first free day'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(22), tests.local_day(23)),
  pg_catalog.jsonb_build_object(
    'available', false,
    'overlapping', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'start_date', tests.local_day(20), 'end_date', tests.local_day(27))),
    'calendar_synced_at', null,
    'feed_count', 1,
    'calendar_degraded', false),
  'a row of the unit that ended long before the stay does not change the result'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(12), tests.local_day(13)) -> 'available',
  'false'::jsonb,
  'a one-night stay inside the busy range is not available'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(8), tests.local_day(10)) -> 'available',
  'true'::jsonb,
  'a stay ending on the busy range''s start date is available'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(14), tests.local_day(16)) -> 'available',
  'true'::jsonb,
  'a stay starting on the busy range''s end date is available'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(8), tests.local_day(10)) -> 'overlapping',
  '[]'::jsonb,
  'an available stay has no overlapping range'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(13), tests.local_day(15)) -> 'available',
  'false'::jsonb,
  'a stay starting on the last busy night is not available'
);

-- Calendar health -----------------------------------------------------------------------------
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(1), tests.local_day(2)) -> 'calendar_synced_at',
  'null'::jsonb,
  'calendar_synced_at is null while the feed never succeeded'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(1), tests.local_day(2)) -> 'feed_count',
  '1'::jsonb,
  'feed_count counts the unit''s feeds'
);

select tests.clear_authentication();
update public.ical_feed set last_success_at = '2026-12-16 08:00:00+00'
  where id = '00000000-0000-0000-0009-00000000000a';
insert into public.ical_feed (
  id, tenant_id, property_unit_id, source, url, next_sync_at, last_success_at
) values ('00000000-0000-0000-0009-0000000000a2', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0002-00000000000a', 'booking', 'https://admin.booking.com/a2.ics',
  '2100-01-01 00:00:00+00', '2026-12-16 06:00:00+00');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select is(
  (public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(1), tests.local_day(2)) ->> 'calendar_synced_at')::timestamptz,
  '2026-12-16 06:00:00+00'::timestamptz,
  'calendar_synced_at is the oldest success when every feed succeeded'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(1), tests.local_day(2)) -> 'feed_count',
  '2'::jsonb,
  'feed_count is 2 with two feeds'
);
select is(
  public.check_availability('00000000-0000-0000-0002-0000000000a3',
    tests.local_day(1), tests.local_day(2)),
  '{"available": true, "overlapping": [], "calendar_synced_at": null, "feed_count": 0,
    "calendar_degraded": false}'::jsonb,
  'a unit without feeds: available, no sync time, feed_count 0'
);

-- Error codes ---------------------------------------------------------------------------------
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(5), tests.local_day(5)),
  '{"error": "check_out_not_after_check_in"}'::jsonb,
  'check-out on the check-in day is check_out_not_after_check_in'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(5), tests.local_day(3)),
  '{"error": "check_out_not_after_check_in"}'::jsonb,
  'check-out before check-in is check_out_not_after_check_in'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(-1), tests.local_day(2)),
  '{"error": "in_the_past"}'::jsonb,
  'a check-in yesterday is in_the_past'
);
select ok(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(0), tests.local_day(1)) ? 'available',
  'a check-in today is allowed'
);
select ok(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(364), tests.local_day(365)) ? 'available',
  'a check-out 365 days ahead is allowed'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(364), tests.local_day(366)),
  '{"error": "too_far_ahead"}'::jsonb,
  'a check-out 366 days ahead is too_far_ahead'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a', null, tests.local_day(2)),
  '{"error": "invalid_dates"}'::jsonb,
  'a missing date is invalid_dates'
);

-- Today follows property.timezone -------------------------------------------------------------
-- Kiritimati (UTC+14) is always one or two dates ahead of Pago Pago (UTC-11).
select tests.clear_authentication();
update public.property set timezone = 'Pacific/Kiritimati'
  where id = '00000000-0000-0000-0001-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    (now() at time zone 'Pacific/Pago_Pago')::date,
    (now() at time zone 'Pacific/Pago_Pago')::date + 3),
  '{"error": "in_the_past"}'::jsonb,
  'in Kiritimati, Pago Pago''s today is already in the past'
);
select ok(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    (now() at time zone 'Pacific/Kiritimati')::date,
    (now() at time zone 'Pacific/Kiritimati')::date + 1) ? 'available',
  'in Kiritimati, Kiritimati''s today is allowed'
);

select tests.clear_authentication();
update public.property set timezone = 'Pacific/Pago_Pago'
  where id = '00000000-0000-0000-0001-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select ok(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    (now() at time zone 'Pacific/Pago_Pago')::date,
    (now() at time zone 'Pacific/Pago_Pago')::date + 1) ? 'available',
  'in Pago Pago, Pago Pago''s today is allowed'
);

select * from finish();
rollback;
