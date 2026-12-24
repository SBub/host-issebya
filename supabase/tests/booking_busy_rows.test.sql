-- Bookings are busy (issue #160, D5): private.unit_busy_rows returns confirmed bookings and holds
-- whose hold_expires_at is in the future, never holds past it, expired or cancelled bookings. So
-- check_availability (members and the agent's get_quote gate) and public_busy_days (the guest
-- calendar on /stay/[unitId]) see the booked nights with no change of their own.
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

-- A booking of unit A [t + p_start, t + p_end) with the given status, as postgres.
create function tests.book_a(
  p_start integer,
  p_end integer,
  p_status text,
  p_hold_expires_at timestamptz default null
)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.booking (
    tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    hold_expires_at, nightly, total_cents, currency, client_request_id
  )
  select '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', tests.local_day(p_start), tests.local_day(p_end), 2,
    p_status, p_hold_expires_at,
    (select pg_catalog.jsonb_agg('{}'::jsonb) from pg_catalog.generate_series(p_start, p_end - 1)),
    10000 * (p_end - p_start), 'EUR', gen_random_uuid();
$$;

select tests.book_a(10, 13, 'confirmed');
select tests.book_a(20, 22, 'hold', now() + interval '30 minutes');
-- Past its hold_expires_at, not yet expired by the sweeper.
select tests.book_a(30, 32, 'hold', now() - interval '1 minute');
select tests.book_a(40, 42, 'expired');
select tests.book_a(40, 42, 'cancelled');
-- A booking right before an imported blocked date: one busy run.
select tests.book_a(60, 62, 'confirmed');
insert into public.blocked_date (
  tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0009-00000000000a', 'next-to-booking', tests.local_day(62),
  tests.local_day(64));

-- unit_busy_rows ---------------------------------------------------------------------------------
select results_eq(
  $$select start_date, end_date from private.unit_busy_rows(
    '00000000-0000-0000-0002-00000000000a', tests.local_day(0), tests.local_day(100))
    order by start_date$$,
  $$values (tests.local_day(10), tests.local_day(13)), (tests.local_day(20), tests.local_day(22)),
    (tests.local_day(60), tests.local_day(62)), (tests.local_day(62), tests.local_day(64))$$,
  'unit_busy_rows returns confirmed bookings, live holds and blocked dates, never a hold past its expiry, expired or cancelled'
);

-- check_availability as owner A --------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13)) -> 'available',
  'false'::jsonb,
  'the nights of a confirmed booking are not available'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13)) -> 'overlapping',
  pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'start_date', tests.local_day(10), 'end_date', tests.local_day(13))),
  'the booking is the overlapping run'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(7), tests.local_day(10)) -> 'available',
  'true'::jsonb,
  'a stay ending on the booking''s start date is available'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(13), tests.local_day(15)) -> 'available',
  'true'::jsonb,
  'a stay starting on the booking''s end date is available'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(20), tests.local_day(21)) -> 'available',
  'false'::jsonb,
  'the nights of a live hold are not available'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(30), tests.local_day(32)) -> 'available',
  'true'::jsonb,
  'the nights of a hold past its expiry are available'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(40), tests.local_day(42)) -> 'available',
  'true'::jsonb,
  'the nights of expired and cancelled bookings are available'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(61), tests.local_day(62)) -> 'overlapping',
  pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
    'start_date', tests.local_day(60), 'end_date', tests.local_day(64))),
  'a booking next to a blocked date merges into one run'
);
-- quote_stay prices a stay and never checks busy nights itself: the agent's get_quote gate is
-- check_availability. A quote over booked nights is still a price, not an error.
select ok(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2) ? 'total_cents',
  'quote_stay still prices booked nights (availability is check_availability''s job)'
);

-- The agent's get_quote gate -------------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13)) -> 'available',
  'false'::jsonb,
  'the agent token of a conversation on unit A sees the booked nights'
);

-- Unit B is unaffected ---------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is(
  public.check_availability('00000000-0000-0000-0002-00000000000b',
    tests.local_day(10), tests.local_day(13)) -> 'available',
  'true'::jsonb,
  'unit B is free on the nights booked on unit A'
);

-- The guest calendar ---------------------------------------------------------------------------
select tests.authenticate_as_anon();
select results_eq(
  $$select day from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
    tests.local_day(0), tests.local_day(50))$$,
  $$values (tests.local_day(10)), (tests.local_day(11)), (tests.local_day(12)),
    (tests.local_day(20)), (tests.local_day(21))$$,
  'public_busy_days shows the booked and held nights, not the dead hold, expired or cancelled'
);
select results_eq(
  $$select k from (select * from public.public_busy_days('00000000-0000-0000-0002-00000000000a',
      tests.local_day(0), tests.local_day(50))) r,
    pg_catalog.jsonb_object_keys(pg_catalog.to_jsonb(r)) k
    group by k$$,
  $$values ('day'::text)$$,
  'public_busy_days still exposes only the day, no booking id'
);
select ok(
  not pg_catalog.has_table_privilege('anon', 'public.booking', 'select'),
  'anon still cannot read booking itself'
);

select * from finish();
rollback;
