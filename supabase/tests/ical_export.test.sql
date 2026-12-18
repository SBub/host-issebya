-- public.ical_export and public.rotate_ical_export_token (issue #160, D7): the export calendar of a
-- unit holds only our confirmed bookings and live holds that ended at most 30 days ago, never
-- imported blocked dates (no loops), never another unit's bookings, and never guest, price or
-- status. An unknown token has no row, a unit without bookings an empty list. Members rotate the
-- token; the old one stops working at once.
begin;
select plan(20);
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

-- A booking [t + p_start, t + p_end) of a unit with the given status and id, as postgres.
create function tests.book(
  p_id uuid,
  p_unit uuid,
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
    id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    hold_expires_at, nightly, total_cents, currency, client_request_id
  )
  select p_id, pu.tenant_id, p_unit, '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(p_start), tests.local_day(p_end), 2, p_status, p_hold_expires_at,
    (select pg_catalog.jsonb_agg('{}'::jsonb) from pg_catalog.generate_series(p_start, p_end - 1)),
    12345 * (p_end - p_start), 'EUR', gen_random_uuid()
  from public.property_unit pu
  where pu.id = p_unit;
$$;

select tests.book('00000000-0000-0000-000b-0000000000e1', '00000000-0000-0000-0002-00000000000a',
  10, 13, 'confirmed');
select tests.book('00000000-0000-0000-000b-0000000000e2', '00000000-0000-0000-0002-00000000000a',
  20, 22, 'hold', now() + interval '30 minutes');
select tests.book('00000000-0000-0000-000b-0000000000e3', '00000000-0000-0000-0002-00000000000a',
  -31, -30, 'confirmed');
select tests.book('00000000-0000-0000-000b-0000000000f1', '00000000-0000-0000-0002-00000000000a',
  30, 32, 'hold', now() - interval '1 minute');
select tests.book('00000000-0000-0000-000b-0000000000f2', '00000000-0000-0000-0002-00000000000a',
  40, 42, 'expired');
select tests.book('00000000-0000-0000-000b-0000000000f3', '00000000-0000-0000-0002-00000000000a',
  40, 42, 'cancelled');
select tests.book('00000000-0000-0000-000b-0000000000f4', '00000000-0000-0000-0002-00000000000a',
  -33, -31, 'confirmed');
select tests.book('00000000-0000-0000-000b-0000000000b1', '00000000-0000-0000-0002-00000000000b',
  10, 13, 'confirmed');

-- Unit A4 without bookings.
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency,
  ical_export_token
) values ('00000000-0000-0000-0002-0000000000a4', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A4', 2, 5000, 'EUR', 'token-unit-a4');

-- The export, as anon --------------------------------------------------------------------------
select tests.authenticate_as_anon();
select is(
  (select count(*)::integer from public.ical_export('token-unit-a')),
  1, 'a known token gives one row'
);
select is(
  (select unit_name from public.ical_export('token-unit-a')),
  'Unit A', 'the row names the unit'
);
select is(
  (select array_agg((e ->> 'booking_id')::uuid order by n)
    from public.ical_export('token-unit-a') x,
      pg_catalog.jsonb_array_elements(x.bookings) with ordinality as t (e, n)),
  array[
    '00000000-0000-0000-000b-0000000000e3', '00000000-0000-0000-000b-0000000000e1',
    '00000000-0000-0000-000b-0000000000e2'
  ]::uuid[],
  'only the confirmed bookings, the live hold and the booking that ended 30 days ago, in start order'
);
select results_eq(
  $$select distinct k collate "C"
    from public.ical_export('token-unit-a') x,
      pg_catalog.jsonb_array_elements(x.bookings) e,
      pg_catalog.jsonb_object_keys(e) k
    order by 1$$,
  $$values ('booking_id' collate "C"), ('end_date'), ('start_date'), ('updated_at')$$,
  'each booking has exactly booking_id, start_date, end_date and updated_at'
);
select ok(
  (select x.bookings::text from public.ical_export('token-unit-a') x)
    !~ '(2030-01-10|000a-00000000000a|uid-a|12345|Guest X|0003-0000000000d1|confirmed|hold)',
  'no imported blocked date, price, guest or status appears'
);
select ok(
  (select x.bookings::text from public.ical_export('token-unit-a') x)
    !~ '000b-0000000000b1',
  'a booking of unit B never appears in the export of unit A'
);
select is_empty(
  $$select * from public.ical_export('no-such-token')$$, 'an unknown token gives no row'
);
select is_empty(
  $$select * from public.ical_export(null)$$, 'a null token gives no row'
);
select is(
  (select bookings from public.ical_export('token-unit-a4')),
  '[]'::jsonb, 'a unit without bookings gives one row with an empty list'
);
select ok(
  pg_catalog.has_function_privilege('anon', 'public.ical_export(text, boolean)', 'execute'),
  'anon may call ical_export'
);
select throws_ok(
  $$select count(*) from public.booking$$, '42501', null,
  'anon still cannot select booking itself'
);

-- Rotation ---------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select pg_catalog.set_config(
  'test.rotated', public.rotate_ical_export_token('00000000-0000-0000-0002-00000000000a'), true
);
select ok(
  pg_catalog.current_setting('test.rotated') ~ '^[0-9a-f]{48}$',
  'staff A gets a new 48-character hex token'
);
select isnt(
  pg_catalog.current_setting('test.rotated'), 'token-unit-a', 'the new token differs from the old'
);
select tests.clear_authentication();
select is(
  (select ical_export_token from public.property_unit
    where id = '00000000-0000-0000-0002-00000000000a'),
  pg_catalog.current_setting('test.rotated'),
  'the returned token is the stored one'
);
select tests.authenticate_as_anon();
select is_empty(
  $$select * from public.ical_export('token-unit-a')$$, 'the old token gives no row right away'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select pg_catalog.set_config(
  'test.rotated_again',
  public.rotate_ical_export_token('00000000-0000-0000-0002-00000000000a'),
  true
);
select tests.authenticate_as_anon();
select is_empty(
  format('select * from public.ical_export(%L)', pg_catalog.current_setting('test.rotated')),
  'after a second rotation only the latest token works'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok(
  $$select public.rotate_ical_export_token('00000000-0000-0000-0002-00000000000a')$$,
  '42501', 'not allowed', 'owner B cannot rotate the token of unit A'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select throws_ok(
  $$select public.rotate_ical_export_token('00000000-0000-0000-0002-00000000000a')$$,
  '42501', 'not allowed', 'a stranger cannot rotate the token of unit A'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.rotate_ical_export_token('00000000-0000-0000-0002-0000000000ff')$$,
  '42501', 'not allowed', 'an unknown unit is refused alike'
);
select ok(
  not pg_catalog.has_function_privilege(
    'anon', 'public.rotate_ical_export_token(uuid)', 'execute'),
  'anon cannot rotate a token'
);

select * from finish();
rollback;
