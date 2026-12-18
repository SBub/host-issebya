-- Booking switch follow-ups (issue #217, D5, D7): request_booking_calendar_refresh returns nothing
-- while the switch is off and lets at most one refresh per unit per minute through; a member can
-- insert a unit only through the column INSERT grant (never ical_export_token or
-- ical_export_last_fetched_at); cancel_booking_by_host refuses a booking whose payout was skipped
-- because the charge was refunded or disputed in Stripe.
begin;
select plan(24);
select tests.seed_two_tenants();

create function tests.local_day(p_offset integer)
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'Europe/Lisbon')::date + p_offset;
$$;

-- request_booking_calendar_refresh ----------------------------------------------------------------
-- The switch at its default false, whatever a committed test left behind.
update public.platform_setting set bookings_enabled = false;
select has_column(
  'public', 'ical_feed', 'booking_refresh_requested_at',
  'ical_feed has booking_refresh_requested_at'
);

create temp table feed_before on commit drop as
  select next_sync_at, booking_refresh_requested_at from public.ical_feed
  where id = '00000000-0000-0000-0009-00000000000a';

-- The switch is at its default false.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty(
  $$select * from public.request_booking_calendar_refresh('00000000-0000-0000-0002-00000000000a')$$,
  'the refresh returns no rows while bookings are off'
);
select throws_ok(
  $$select * from public.request_booking_calendar_refresh('00000000-0000-0000-0002-0000000000ff')$$,
  '42501', 'not allowed', 'the refresh of an unknown unit is still 42501 while bookings are off'
);
select tests.clear_authentication();
select is(
  (select next_sync_at from public.ical_feed where id = '00000000-0000-0000-0009-00000000000a'),
  (select next_sync_at from feed_before),
  'the refresh while bookings are off leaves next_sync_at unchanged'
);
select is(
  (select booking_refresh_requested_at from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000a'),
  (select booking_refresh_requested_at from feed_before),
  'the refresh while bookings are off leaves booking_refresh_requested_at unchanged'
);

-- The switch on (rolled back with the transaction).
update public.platform_setting set bookings_enabled = true;
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  $$select feed_id from public.request_booking_calendar_refresh(
    '00000000-0000-0000-0002-00000000000a')$$,
  $$values ('00000000-0000-0000-0009-00000000000a'::uuid)$$,
  'the first refresh of the minute returns one row per feed'
);
select is_empty(
  $$select * from public.request_booking_calendar_refresh('00000000-0000-0000-0002-00000000000a')$$,
  'a second refresh in the same minute returns no rows'
);
-- Another caller in the same minute gets nothing either.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is_empty(
  $$select * from public.request_booking_calendar_refresh('00000000-0000-0000-0002-00000000000a')$$,
  'another caller''s refresh in the same minute returns no rows'
);
select tests.clear_authentication();
select ok(
  (select booking_refresh_requested_at = now() from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000a'),
  'the refresh stamps booking_refresh_requested_at'
);
update public.ical_feed set booking_refresh_requested_at = now() - interval '2 minutes'
  where id = '00000000-0000-0000-0009-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  $$select feed_id from public.request_booking_calendar_refresh(
    '00000000-0000-0000-0002-00000000000a')$$,
  $$values ('00000000-0000-0000-0009-00000000000a'::uuid)$$,
  'a refresh in a later minute returns the row again'
);
select tests.clear_authentication();
update public.platform_setting set bookings_enabled = false;

-- property_unit INSERT grant ----------------------------------------------------------------------
select is(
  pg_catalog.has_column_privilege('authenticated', 'public.property_unit',
    'ical_export_token', 'INSERT'),
  false,
  'authenticated cannot insert ical_export_token'
);
select is(
  pg_catalog.has_column_privilege('authenticated', 'public.property_unit',
    'ical_export_last_fetched_at', 'INSERT'),
  false,
  'authenticated cannot insert ical_export_last_fetched_at'
);
select is(
  pg_catalog.has_column_privilege('authenticated', 'public.property_unit', 'id', 'INSERT'),
  false,
  'authenticated cannot insert id'
);
select is(
  pg_catalog.has_table_privilege('authenticated', 'public.property_unit', 'INSERT'),
  false,
  'authenticated has no table-wide INSERT on property_unit'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.property_unit (
      tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency,
      ical_export_token
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'room', 'Forged token', 2, 5000, 'EUR', 'forged')$$,
  '42501', null, 'an owner cannot insert a unit with a chosen export token'
);
select throws_ok(
  $$insert into public.property_unit (
      tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency,
      ical_export_last_fetched_at
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'room', 'Forged stamp', 2, 5000, 'EUR', now())$$,
  '42501', null, 'an owner cannot insert a unit with a forged export fetch stamp'
);
-- The unit form's insert (every column of unitPatch plus tenant_id and property_id, returning id).
select lives_ok(
  $$insert into public.property_unit (
      tenant_id, property_id, name, type, description, max_guests, nightly_price_cents, currency,
      check_in_time, check_out_time, amenities, house_rules, chat_enabled
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0001-00000000000a',
      'Unit form', 'apartment', 'Bright', 3, 12000, 'EUR', '15:00', '11:00', array['wifi'],
      'No parties', true)
    returning id$$,
  'an owner''s unit form insert still works'
);
select tests.clear_authentication();

-- cancel_booking_by_host of a booking refunded or disputed in Stripe ------------------------------
-- Confirmed, paid bookings of unit A (guest X): c1 refunded outside the app, c2 disputed, c3 with
-- nothing to pay out (total = fee).
insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  nightly, total_cents, platform_fee_cents, currency, client_request_id
)
select ('00000000-0000-0000-000c-00000000021' || n)::uuid, '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
  tests.local_day(20 + 10 * n), tests.local_day(22 + 10 * n), 2, 'confirmed',
  '[{}, {}]', case when n = 3 then 2000 else 20000 end, 2000, 'EUR', gen_random_uuid()
from generate_series(1, 3) as n;

insert into public.payment (
  tenant_id, booking_id, stripe_checkout_session_id, stripe_payment_intent_id, stripe_charge_id,
  amount_cents, currency, status, paid_at
)
select k.tenant_id, k.id, 'cs_sf_' || right(k.id::text, 1), 'pi_sf_' || right(k.id::text, 1),
  'ch_sf_' || right(k.id::text, 1), k.total_cents, k.currency, 'paid', now()
from public.booking k
where k.id::text like '00000000-0000-0000-000c-00000000021%';

select set_config('role', 'service_role', true);
select public.skip_transfer('00000000-0000-0000-000c-000000000211', 'refunded_outside_app');
select public.skip_transfer('00000000-0000-0000-000c-000000000212', 'disputed');
select public.skip_transfer('00000000-0000-0000-000c-000000000213', 'Nothing to pay out.');
reset role;

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000211', null)$$,
  'P0001', 'refunded_outside_app', 'a booking refunded outside the app cannot be cancelled'
);
select throws_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000212', null)$$,
  'P0001', 'refunded_outside_app', 'a disputed booking cannot be cancelled'
);
select lives_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000213', null)$$,
  'a booking skipped with nothing to pay out still cancels'
);
select tests.clear_authentication();

select results_eq(
  $$select id, status from public.booking
    where id::text like '00000000-0000-0000-000c-00000000021%' order by id$$,
  $$values ('00000000-0000-0000-000c-000000000211'::uuid, 'confirmed'::text),
    ('00000000-0000-0000-000c-000000000212'::uuid, 'confirmed'::text),
    ('00000000-0000-0000-000c-000000000213'::uuid, 'cancelled'::text)$$,
  'the refused bookings stay confirmed; the plain skipped one is cancelled'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id in ('00000000-0000-0000-000c-000000000211',
      '00000000-0000-0000-000c-000000000212')
      and type in ('refund_requested', 'cancelled')),
  0,
  'the refused cancels write no cancelled or refund_requested event'
);
select is(
  (select count(*)::integer from public.payment
    where booking_id in ('00000000-0000-0000-000c-000000000211',
      '00000000-0000-0000-000c-000000000212')
      and status = 'paid'),
  2,
  'the refused cancels leave the payments paid'
);
select is(
  (select status from public.payment where booking_id = '00000000-0000-0000-000c-000000000213'),
  'refund_pending',
  'the plain skipped booking''s payment waits for its refund'
);

select * from finish();
rollback;
