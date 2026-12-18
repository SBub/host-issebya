-- The database switch for bookings and the per-guest hold cap (issue #197, D5):
-- platform_setting.bookings_enabled refuses holds and pages with bookings_disabled and makes
-- unit_bookable false; a guest with 2 live holds is refused with too_many_holds (an expired hold
-- does not count); booking_page's own_hold_id; booking_checkout_snapshot written by the hold and
-- read through guest_booking, unchanged by a unit rename; unit_booking_horizon; isolation and
-- grants of platform_setting and booking_checkout_snapshot.
begin;
select plan(37);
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

-- Fixture -------------------------------------------------------------------------------------
-- Tenant A can take bookings, unit A's feed succeeded just now, unit A2 (tenant A, no feed).
update public.tenant
  set stripe_account_id = 'acct_test_a',
    stripe_account_transfers_active = true,
    stripe_account_payouts_enabled = true
  where id = '00000000-0000-0000-0000-00000000000a';
update public.ical_feed set last_success_at = now()
  where id = '00000000-0000-0000-0009-00000000000a';
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values
  ('00000000-0000-0000-0002-0000000000a2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A2', 2, 5000, 'EUR');

-- The switch is off by default ------------------------------------------------------------------
select is(private.bookings_enabled(), false, 'bookings are disabled by default');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2, gen_random_uuid())$$,
  'P0001', 'bookings_disabled', 'a hold is refused while the switch is off'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2) ->> 'reason',
  'bookings_disabled',
  'the page says bookings are disabled while the switch is off'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.unit_bookable('00000000-0000-0000-0002-00000000000a'),
  false,
  'unit_bookable is false while the switch is off, although the tenant is ready'
);

select tests.clear_authentication();
update public.platform_setting set bookings_enabled = true;

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.unit_bookable('00000000-0000-0000-0002-00000000000a'),
  true,
  'unit_bookable is true once the switch is on'
);

-- The cap: 2 live holds per guest, across units ---------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select created from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2, '00000000-0000-0000-000c-0000000001e1')),
  true,
  'the first hold of the guest is created'
);
select is(
  (select created from public.create_booking_hold('00000000-0000-0000-0002-0000000000a2',
    tests.local_day(10), tests.local_day(11), 2, '00000000-0000-0000-000c-0000000001e2')),
  true,
  'the second hold of the guest, on another unit, is created'
);
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(20), tests.local_day(22), 2, gen_random_uuid())$$,
  'P0001', 'too_many_holds', 'a third live hold of the guest is refused'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(20), tests.local_day(22), 2) ->> 'reason',
  'too_many_holds',
  'the page says the guest has too many holds'
);
select is(
  (select created from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(10), tests.local_day(13), 2, '00000000-0000-0000-000c-0000000001e1')),
  false,
  'a double press of an existing hold still returns it at the cap'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(20), tests.local_day(22), 2) ->> 'bookable',
  'true',
  'another guest is not affected by the cap'
);

-- own_hold_id ------------------------------------------------------------------------------------
select tests.clear_authentication();
select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000001e1'
  \gset h1_
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(11), tests.local_day(12), 2) ->> 'own_hold_id',
  :'h1_id',
  'own_hold_id is the guest''s live hold overlapping the stay'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(13), tests.local_day(15), 2) ->> 'own_hold_id',
  null::text,
  'own_hold_id is null for a stay that does not overlap the hold'
);
select is(
  public.booking_page('00000000-0000-0000-0002-0000000000a2',
    tests.local_day(12), tests.local_day(13), 2) ->> 'own_hold_id',
  null::text,
  'own_hold_id is null for another unit''s stay'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(11), tests.local_day(12), 2) ->> 'own_hold_id',
  null::text,
  'another guest gets no own_hold_id'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(11), tests.local_day(12), 2) ->> 'reason',
  'unavailable',
  'another guest sees the nights as unavailable'
);

-- The Checkout snapshot --------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  format('select unit_name, checkout_item_name, checkout_customer_email
    from public.guest_booking(%L)', :'h1_id'),
  format($$values ('Unit A'::text, %L::text, 'guest-x@test.local'::text)$$,
    'Unit A, 3 nights, ' || to_char(tests.local_day(10), 'YYYY-MM-DD') || ' to '
      || to_char(tests.local_day(13), 'YYYY-MM-DD')),
  'guest_booking returns the snapshot: the item name and the guest''s email'
);
select is(
  (select checkout_item_name from public.guest_booking(
    (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000001e2'))),
  'Unit A2, 1 night, ' || to_char(tests.local_day(10), 'YYYY-MM-DD') || ' to '
    || to_char(tests.local_day(11), 'YYYY-MM-DD'),
  'a one-night stay says 1 night'
);
select tests.clear_authentication();
update public.property_unit set name = 'Unit A renamed'
  where id = '00000000-0000-0000-0002-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  format('select unit_name, checkout_item_name from public.guest_booking(%L)', :'h1_id'),
  format($$values ('Unit A renamed'::text, %L::text)$$,
    'Unit A, 3 nights, ' || to_char(tests.local_day(10), 'YYYY-MM-DD') || ' to '
      || to_char(tests.local_day(13), 'YYYY-MM-DD')),
  'a unit rename changes unit_name but never the snapshot'
);
select tests.clear_authentication();
select is(
  (select count(*)::integer from public.booking_checkout_snapshot s
    join public.booking k on k.id = s.booking_id
    where k.guest_id = '00000000-0000-0000-0003-0000000000d1' and s.tenant_id = k.tenant_id),
  2,
  'each hold has one snapshot with the booking''s tenant'
);

-- An expired hold does not count against the cap ---------------------------------------------------
update public.booking set hold_expires_at = now() - interval '1 second'
  where id = :'h1_id';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select created from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(20), tests.local_day(22), 2, gen_random_uuid())),
  true,
  'once a hold is past hold_expires_at, the guest may hold another stay'
);

-- unit_booking_horizon ----------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.unit_booking_horizon('00000000-0000-0000-0002-00000000000a'),
  tests.local_day(90),
  'the horizon is today + 90 in the property''s time zone'
);
select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a');
select is(
  public.unit_booking_horizon('00000000-0000-0000-0002-00000000000a'),
  tests.local_day(90),
  'the agent token of a conversation on the unit reads the horizon'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok(
  $$select public.unit_booking_horizon('00000000-0000-0000-0002-00000000000a')$$,
  '42501', 'not allowed', 'a member of another tenant cannot read the horizon'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select throws_ok(
  $$select public.unit_booking_horizon('00000000-0000-0000-0002-00000000000a')$$,
  '42501', 'not allowed', 'a stranger cannot read the horizon'
);

-- Isolation and grants ---------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.booking_checkout_snapshot$$,
  '42501', null, 'a member cannot read booking_checkout_snapshot'
);
select throws_ok(
  $$select * from public.platform_setting$$,
  '42501', null, 'a member cannot read platform_setting'
);
select throws_ok(
  $$update public.platform_setting set bookings_enabled = false$$,
  '42501', null, 'a member cannot flip the switch'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select * from public.booking_checkout_snapshot$$,
  '42501', null, 'a guest cannot read booking_checkout_snapshot, not even their own'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.platform_setting$$,
  '42501', null, 'anon cannot read platform_setting'
);
select tests.clear_authentication();

select is_empty(
  $$select r || ' ' || t || ' ' || p
    from unnest(array['anon', 'authenticated']) r
    cross join unnest(array['public.platform_setting', 'public.booking_checkout_snapshot']) t
    cross join unnest(array['select', 'insert', 'update', 'delete']) p
    where pg_catalog.has_table_privilege(r, t, p)$$,
  'anon and authenticated have no privilege on platform_setting and booking_checkout_snapshot'
);
select is_empty(
  $$select p from unnest(array['insert', 'delete', 'truncate']) p
    where pg_catalog.has_table_privilege('service_role', 'public.platform_setting', p)$$,
  'the service role cannot insert, delete or truncate platform_setting'
);
select ok(
  pg_catalog.has_table_privilege('service_role', 'public.platform_setting', 'select')
    and pg_catalog.has_column_privilege('service_role', 'public.platform_setting',
      'bookings_enabled', 'update'),
  'the service role reads platform_setting and flips bookings_enabled'
);
select throws_ok(
  $$insert into public.platform_setting (id) values (false)$$,
  '23514', null, 'platform_setting has no second row'
);
select is(
  (select pg_catalog.bool_and(c.relrowsecurity) from pg_catalog.pg_class c
    where c.oid in ('public.platform_setting'::regclass,
      'public.booking_checkout_snapshot'::regclass)),
  true,
  'RLS is enabled on platform_setting and booking_checkout_snapshot'
);
select is_empty(
  $$select f || ' ' || r from unnest(array[
      'private.bookings_enabled()',
      'private.booking_last_check_out(uuid)',
      'private.booking_checkout_item_name(text, date, date)'
    ]) f
    cross join unnest(array['anon', 'authenticated', 'service_role']) r
    where pg_catalog.has_function_privilege(r, f, 'execute')$$,
  'nobody but postgres executes the new private functions'
);
select is_empty(
  $$select f from unnest(array[
      'public.unit_booking_horizon(uuid)',
      'public.guest_booking(uuid)'
    ]) f
    where pg_catalog.has_function_privilege('anon', f, 'execute')
      or not pg_catalog.has_function_privilege('authenticated', f, 'execute')$$,
  'unit_booking_horizon and the recreated guest_booking are for authenticated only'
);

select * from finish();
rollback;
