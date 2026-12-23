-- The booking hold and Checkout records (issue #162, D2, D5): create_booking_hold's refusal codes,
-- idempotency by client_request_id, the price copied from quote_stay_raw across a season, the fee
-- snapshot, stale hold expiry, booking_no_overlap; booking_page; quote_stay unchanged;
-- unit_bookable; request_booking_calendar_refresh; public.payment (UNIQUEs, foreign key, immutable
-- tenant_id, isolation); record_booking_checkout, release_booking_hold, guest_booking; grants.
begin;
select plan(97);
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
-- Tenant A can take bookings; B cannot. Unit A's feed succeeded just now. Unit A: 10000 cents,
-- Summer [day 20, day 25) at 15001 (odd, for the fee truncation). Unit A2 (tenant A, no feed).
-- Owner A also has a guest row (own_unit), the stranger has none.
update public.tenant
  set stripe_account_id = 'acct_test_a',
    stripe_account_transfers_active = true,
    stripe_account_payouts_enabled = true
  where id = '00000000-0000-0000-0000-00000000000a';
update public.ical_feed set last_success_at = now()
  where id = '00000000-0000-0000-0009-00000000000a';
update public.property_unit set cancellation_policy_text = 'Free cancellation up to 7 days.'
  where id = '00000000-0000-0000-0002-00000000000a';
insert into public.price_period
  (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a', 'Summer',
    tests.local_day(20), tests.local_day(25), 15001);
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values
  ('00000000-0000-0000-0002-0000000000a2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A2', 2, 5000, 'EUR');
insert into public.guest (id, user_id, name) values
  ('00000000-0000-0000-0003-0000000000a1', '00000000-0000-0000-0000-0000000000a1', 'Owner A');
-- The database switch is on for this file (issue #197; rolled back with the transaction).
update public.platform_setting set bookings_enabled = true;

-- Refusals of create_booking_hold (guest X) -----------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');

select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000b',
    tests.local_day(10), tests.local_day(12), 2, gen_random_uuid())$$,
  'P0001', 'bookings_off_for_unit', 'a unit of a tenant that cannot take bookings is refused'
);
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(-1), tests.local_day(2), 2, gen_random_uuid())$$,
  'P0001', 'in_the_past', 'a stay starting yesterday is refused'
);
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(5), tests.local_day(5), 2, gen_random_uuid())$$,
  'P0001', 'check_out_not_after_check_in', 'a stay of zero nights is refused'
);
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(5), tests.local_day(7), 3, gen_random_uuid())$$,
  'P0001', 'too_many_guests', 'more guests than max_guests are refused'
);
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(5), tests.local_day(7), 0, gen_random_uuid())$$,
  'P0001', 'invalid_guests', 'zero guests are refused'
);
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(88), tests.local_day(91), 2, gen_random_uuid())$$,
  'P0001', 'too_far_ahead_for_booking', 'a check-out at today + 91 is refused'
);
select is(
  (select created from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(87), tests.local_day(90), 2, gen_random_uuid())),
  true,
  'a check-out at today + 90 is accepted'
);
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(5), tests.local_day(7), 2, null)$$,
  '22004', null, 'a hold without client_request_id is refused'
);
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-0000000000ff',
    tests.local_day(5), tests.local_day(7), 2, gen_random_uuid())$$,
  '42501', 'not allowed', 'an unknown unit is 42501'
);

select tests.clear_authentication();
update public.ical_feed set last_success_at = now() - interval '31 minutes'
  where id = '00000000-0000-0000-0009-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(5), tests.local_day(7), 2, gen_random_uuid())$$,
  'P0001', 'calendar_not_confirmed', 'a feed last synced 31 minutes ago refuses the hold'
);
select tests.clear_authentication();
update public.ical_feed set last_success_at = now(), degraded_since = now()
  where id = '00000000-0000-0000-0009-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(5), tests.local_day(7), 2, gen_random_uuid())$$,
  'P0001', 'calendar_not_confirmed', 'a degraded feed refuses the hold'
);
select tests.clear_authentication();
update public.ical_feed set degraded_since = null
  where id = '00000000-0000-0000-0009-00000000000a';
insert into public.blocked_date (
  tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0009-00000000000a', 'uid-hold-test', tests.local_day(10),
    tests.local_day(12));
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(11), tests.local_day(13), 2, gen_random_uuid())$$,
  'P0001', 'unavailable', 'a stay overlapping a blocked date is refused'
);
select is(
  (select created from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(12), tests.local_day(14), 2, gen_random_uuid())),
  true,
  'a stay starting on the check-out day of a blocked date is accepted'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(5), tests.local_day(7), 2, gen_random_uuid())$$,
  'P0001', 'own_unit', 'a member of the unit''s tenant cannot hold its unit'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(5), tests.local_day(7), 2, gen_random_uuid())$$,
  '42501', 'not allowed', 'a user without a guest row is 42501'
);

-- The per-guest cap (issue #197): the two holds accepted above stop being live, so guest X stays
-- within 2 live holds below.
select tests.clear_authentication();
update public.booking set hold_expires_at = now() - interval '1 second'
  where guest_id = '00000000-0000-0000-0003-0000000000d1' and status = 'hold';

-- Idempotency (guest X, request R1, [day 40, day 42)) -------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select created from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(40), tests.local_day(42), 2, '00000000-0000-0000-000c-0000000000e1')),
  true,
  'the first call with a request id creates the hold'
);
select is(
  (select created from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(40), tests.local_day(42), 2, '00000000-0000-0000-000c-0000000000e1')),
  false,
  'the second call with the same request id creates nothing'
);
select is(
  (select booking_id from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(50), tests.local_day(52), 2, '00000000-0000-0000-000c-0000000000e1')),
  (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e1'),
  'the same request id returns the stored booking, even with other dates'
);
select tests.clear_authentication();
select is(
  (select count(*)::integer from public.booking
    where client_request_id = '00000000-0000-0000-000c-0000000000e1'),
  1,
  'one booking exists for the request id'
);
select is(
  (select count(*)::integer from public.booking_event e
    join public.booking k on k.id = e.booking_id
    where k.client_request_id = '00000000-0000-0000-000c-0000000000e1'
      and e.type = 'hold_created'),
  1,
  'one hold_created event exists for the request id'
);
select is(
  (select data from public.booking_event e
    join public.booking k on k.id = e.booking_id
    where k.client_request_id = '00000000-0000-0000-000c-0000000000e1'),
  '{"total_cents": 20000, "currency": "EUR"}'::jsonb,
  'hold_created carries the total and currency'
);

-- Price copy across a season boundary (R2, [day 19, day 22)) -------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select total_cents from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(19), tests.local_day(22), 2, '00000000-0000-0000-000c-0000000000e2')),
  40002::bigint,
  'the hold returns the total of one base night and two Summer nights'
);
select tests.clear_authentication();
select is(
  (select nightly from public.booking
    where client_request_id = '00000000-0000-0000-000c-0000000000e2'),
  private.quote_stay_raw('00000000-0000-0000-0002-00000000000a',
    tests.local_day(19), tests.local_day(22), 2) -> 'nightly',
  'the hold''s nightly rows equal quote_stay_raw''s'
);
select is(
  (select total_cents from public.booking
    where client_request_id = '00000000-0000-0000-000c-0000000000e2'),
  (private.quote_stay_raw('00000000-0000-0000-0002-00000000000a',
    tests.local_day(19), tests.local_day(22), 2) ->> 'total_cents')::bigint,
  'the hold''s total equals quote_stay_raw''s'
);
select is(
  (select currency from public.booking
    where client_request_id = '00000000-0000-0000-000c-0000000000e2'),
  'EUR',
  'the hold''s currency is the unit''s'
);
select is(
  (select hold_expires_at - created_at from public.booking
    where client_request_id = '00000000-0000-0000-000c-0000000000e2'),
  interval '36 minutes',
  'a hold expires 36 minutes after it was created'
);
select is(
  (select platform_fee_cents from public.booking
    where client_request_id = '00000000-0000-0000-000c-0000000000e2'),
  4000::bigint,
  'the platform fee is 10 percent of the total, truncated (40002 * 1000 / 10000)'
);

-- The per-guest cap (issue #197): R2 stops being live, so R1 and R3 are guest X's two live holds.
update public.booking set hold_expires_at = now() - interval '1 second'
  where client_request_id = '00000000-0000-0000-000c-0000000000e2';

-- Fee snapshot: platform_fee_bps replaced inside this transaction (R3, two Summer nights).
create or replace function private.platform_fee_bps()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 1234;
$$;
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select total_cents from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(22), tests.local_day(24), 2, '00000000-0000-0000-000c-0000000000e3')),
  30002::bigint,
  'two Summer nights cost 30002 cents'
);
select tests.clear_authentication();
select is(
  (select platform_fee_cents from public.booking
    where client_request_id = '00000000-0000-0000-000c-0000000000e3'),
  3702::bigint,
  'the fee is total * bps / 10000 in integer arithmetic, truncated (30002 * 1234 / 10000)'
);
create or replace function private.platform_fee_bps()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 1000;
$$;
select is(
  (select platform_fee_cents from public.booking
    where client_request_id = '00000000-0000-0000-000c-0000000000e3'),
  3702::bigint,
  'a later rate change leaves the hold''s fee snapshot alone'
);

-- Stale holds ------------------------------------------------------------------------------------
insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  hold_expires_at, nightly, total_cents, currency, client_request_id
) values
  ('00000000-0000-0000-000b-0000000000f1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d2',
    tests.local_day(60), tests.local_day(62), 2, 'hold', now() - interval '1 minute',
    '[{}, {}]', 20000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-0000000000f2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-0000000000a2', '00000000-0000-0000-0003-0000000000d2',
    tests.local_day(60), tests.local_day(62), 2, 'hold', now() - interval '1 minute',
    '[{}, {}]', 10000, 'EUR', gen_random_uuid());
-- Guest Y holds here: guest X already has two live holds (R1, R3), the per-guest cap (issue #197).
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is(
  (select created from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(60), tests.local_day(62), 2, '00000000-0000-0000-000c-0000000000e4')),
  true,
  'a hold over the nights of a stale hold succeeds'
);
select tests.clear_authentication();
select is(
  (select status from public.booking where id = '00000000-0000-0000-000b-0000000000f1'),
  'expired',
  'the stale hold of the unit is expired'
);
select results_eq(
  $$select type, data from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000000f1'$$,
  $$values ('expired'::text, '{"reason": "hold_expired"}'::jsonb)$$,
  'the stale hold has exactly one expired event'
);
select is(
  (select status from public.booking where id = '00000000-0000-0000-000b-0000000000f2'),
  'hold',
  'a stale hold of another unit is not touched'
);

-- booking_no_overlap -----------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select throws_ok(
  $$select * from public.create_booking_hold('00000000-0000-0000-0002-00000000000a',
    tests.local_day(41), tests.local_day(43), 2, gen_random_uuid())$$,
  '23P01', 'conflicting key value violates exclusion constraint "booking_no_overlap"',
  'an overlapping hold of another guest raises 23P01 naming booking_no_overlap'
);

-- booking_page (guest Y) ------------------------------------------------------------------------
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(30), tests.local_day(32), 2) ->> 'bookable',
  'true',
  'a free stay is bookable'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(30), tests.local_day(32), 2) -> 'hold_minutes',
  '36'::jsonb,
  'the page says the hold lasts 36 minutes'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(30), tests.local_day(32), 2) -> 'unit',
  pg_catalog.jsonb_build_object(
    'id', '00000000-0000-0000-0002-00000000000a',
    'name', 'Unit A',
    'property_name', 'Property A',
    'timezone', 'Europe/Lisbon',
    'cancellation_policy_text', 'Free cancellation up to 7 days.',
    'max_guests', 2
  ),
  'the page returns the unit''s display fields and cancellation policy'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(30), tests.local_day(32), 2) -> 'quote' -> 'total_cents',
  '20000'::jsonb,
  'the page returns the quote'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(41), tests.local_day(43), 2) ->> 'reason',
  'unavailable',
  'a live hold of another guest makes the stay unavailable'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(11), tests.local_day(12), 2) ->> 'reason',
  'unavailable',
  'a blocked date makes the stay unavailable'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000b',
    tests.local_day(30), tests.local_day(32), 2) ->> 'reason',
  'bookings_off_for_unit',
  'the page says the tenant cannot take bookings'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(88), tests.local_day(91), 2) ->> 'reason',
  'too_far_ahead_for_booking',
  'the page refuses a check-out beyond 90 days'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(-1), tests.local_day(1), 2) ->> 'reason',
  'in_the_past',
  'the page passes the quote error through'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(30), tests.local_day(32), 2) ->> 'bookable',
  'true',
  'a logged-in user without a guest row can read the page'
);
select throws_ok(
  $$select public.booking_page('00000000-0000-0000-0002-0000000000ff',
    tests.local_day(30), tests.local_day(32), 2)$$,
  '42501', 'not allowed', 'the page of an unknown unit is 42501'
);
select tests.clear_authentication();
update public.ical_feed set last_success_at = null
  where id = '00000000-0000-0000-0009-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(30), tests.local_day(32), 2) ->> 'reason',
  'calendar_not_confirmed',
  'a feed that never synced makes the page wait for the calendars'
);
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(30), tests.local_day(32), 2) -> 'calendar_fresh',
  'false'::jsonb,
  'calendar_fresh is false while a feed never synced'
);
select tests.clear_authentication();
update public.ical_feed set last_success_at = now()
  where id = '00000000-0000-0000-0009-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.booking_page('00000000-0000-0000-0002-00000000000a',
    tests.local_day(30), tests.local_day(32), 2) ->> 'reason',
  'own_unit',
  'a member sees own_unit'
);

-- quote_stay keeps its access rule and result ----------------------------------------------------
select tests.clear_authentication();
select private.quote_stay_raw('00000000-0000-0000-0002-00000000000a',
  tests.local_day(19), tests.local_day(22), 2) as raw_quote \gset
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(19), tests.local_day(22), 2)$$,
  '42501', 'not allowed', 'quote_stay is still 42501 for a guest'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(19), tests.local_day(22), 2),
  :'raw_quote'::jsonb,
  'quote_stay for a member equals quote_stay_raw'
);
select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0004-00000000000a');
select is(
  public.quote_stay('00000000-0000-0000-0002-00000000000a',
    tests.local_day(19), tests.local_day(22), 2),
  :'raw_quote'::jsonb,
  'quote_stay for the conversation''s agent token equals quote_stay_raw'
);

-- unit_bookable ---------------------------------------------------------------------------------
select is(
  public.unit_bookable('00000000-0000-0000-0002-00000000000a'),
  true,
  'the agent token sees its unit as bookable when the tenant is ready'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.unit_bookable('00000000-0000-0000-0002-00000000000a'),
  true,
  'a member sees the unit as bookable when the tenant is ready'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is(
  public.unit_bookable('00000000-0000-0000-0002-00000000000b'),
  false,
  'a member of a tenant that is not ready sees false'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.unit_bookable('00000000-0000-0000-0002-00000000000a')$$,
  '42501', 'not allowed', 'a guest cannot ask unit_bookable'
);

-- request_booking_calendar_refresh (guest X) -----------------------------------------------------
select results_eq(
  $$select feed_id, source from public.request_booking_calendar_refresh(
    '00000000-0000-0000-0002-00000000000a')$$,
  $$values ('00000000-0000-0000-0009-00000000000a'::uuid, 'airbnb'::text)$$,
  'the refresh returns one row per feed of the unit'
);
-- The unit's refresh of this minute is used; clear the stamp so the next call returns the row.
select tests.clear_authentication();
update public.ical_feed set booking_refresh_requested_at = null
  where id = '00000000-0000-0000-0009-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select pg_catalog.to_jsonb(r) ? 'url'
    from public.request_booking_calendar_refresh('00000000-0000-0000-0002-00000000000a') r),
  false,
  'the refresh never returns the feed URL'
);
select is_empty(
  $$select * from public.request_booking_calendar_refresh('00000000-0000-0000-0002-00000000000a')$$,
  'a second refresh in the same minute returns no rows'
);
select throws_ok(
  $$select * from public.request_booking_calendar_refresh('00000000-0000-0000-0002-0000000000ff')$$,
  '42501', 'not allowed', 'the refresh of an unknown unit is 42501'
);
select tests.clear_authentication();
select ok(
  (select next_sync_at <= pg_catalog.date_trunc('minute', now()) from public.ical_feed
    where id = '00000000-0000-0000-0009-00000000000a'),
  'the refresh made the feed due this minute'
);

-- record_booking_checkout (guest X, R1) ----------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.record_booking_checkout(
    (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e1'),
    'pi_not_a_session')$$,
  '22023', null, 'a session id without cs_ is refused'
);
select is(
  public.record_booking_checkout(
    (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e1'),
    'cs_test_r1'),
  true,
  'the first record of a session inserts the payment'
);
select is(
  public.record_booking_checkout(
    (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e1'),
    'cs_test_r1'),
  false,
  'the same session again records nothing'
);
select throws_ok(
  $$select public.record_booking_checkout(
    (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e1'),
    'cs_test_other')$$,
  '23505', null, 'another session for the same booking raises 23505'
);
select tests.clear_authentication();
select is(
  (select count(*)::integer from public.booking_event e
    join public.booking k on k.id = e.booking_id
    where k.client_request_id = '00000000-0000-0000-000c-0000000000e1'
      and e.type = 'checkout_opened'),
  1,
  'one checkout_opened event exists'
);
select results_eq(
  $$select p.amount_cents, p.currency, p.status from public.payment p
    join public.booking k on k.id = p.booking_id
    where k.client_request_id = '00000000-0000-0000-000c-0000000000e1'$$,
  $$values (20000::bigint, 'EUR'::text, 'open'::text)$$,
  'the payment copies the booking''s total and currency and is open'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select throws_ok(
  $$select public.record_booking_checkout(
    (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e2'),
    'cs_test_y')$$,
  '42501', 'not allowed', 'another guest cannot record a session'
);

-- release_booking_hold ---------------------------------------------------------------------------
select throws_ok(
  $$select public.release_booking_hold(
    (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e1'))$$,
  '42501', 'not allowed', 'another guest cannot release a hold'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  public.release_booking_hold(
    (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e1')),
  false,
  'a hold with a payment is not released'
);
select is(
  public.release_booking_hold(
    (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e3')),
  true,
  'a hold without a payment is released'
);
select throws_ok(
  $$select public.record_booking_checkout(
    (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e3'),
    'cs_test_r3')$$,
  'P0001', 'booking_not_on_hold', 'a booking that is not on hold cannot record a session'
);
select tests.clear_authentication();
select results_eq(
  $$select k.status, e.data from public.booking k
    join public.booking_event e on e.booking_id = k.id and e.type = 'cancelled'
    where k.client_request_id = '00000000-0000-0000-000c-0000000000e3'$$,
  $$values ('cancelled'::text, '{"reason": "checkout_not_started"}'::jsonb)$$,
  'the released hold is cancelled with one cancelled event'
);
select is(
  (select status from public.booking
    where client_request_id = '00000000-0000-0000-000c-0000000000e1'),
  'hold',
  'the hold with a payment stays on hold'
);

-- guest_booking ---------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  $$select status, nights, total_cents, payment_status, unit_name, timezone
    from public.guest_booking(
      (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e1'))$$,
  $$values ('hold'::text, 2, 20000::bigint, 'open'::text, 'Unit A'::text, 'Europe/Lisbon'::text)$$,
  'the guest reads their booking with the payment status'
);
select is_empty(
  $$select k from public.guest_booking(
      (select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e1')) g,
    pg_catalog.jsonb_object_keys(pg_catalog.to_jsonb(g)) k
    where k like 'stripe%'$$,
  'guest_booking returns no Stripe id'
);
select tests.clear_authentication();
select id from public.booking where client_request_id = '00000000-0000-0000-000c-0000000000e1'
  \gset r1_
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is_empty(
  format('select * from public.guest_booking(%L)', :'r1_id'),
  'another guest gets no row'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is_empty(
  format('select * from public.guest_booking(%L)', :'r1_id'),
  'a member of the tenant gets no row'
);

-- payment isolation -----------------------------------------------------------------------------
select is(
  (select count(*)::integer from public.payment),
  1,
  'a member of A reads A''s payment'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is(
  (select count(*)::integer from public.payment),
  0,
  'a member of B reads no payment of A'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select count(*)::integer from public.payment),
  0,
  'the guest reads no payment row, not even their own'
);
select throws_ok(
  format($$insert into public.payment (tenant_id, booking_id, stripe_checkout_session_id,
    amount_cents, currency) values ('00000000-0000-0000-0000-00000000000a', %L, 'cs_x', 1, 'EUR')$$,
    :'r1_id'),
  '42501', null, 'authenticated cannot insert a payment'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$update public.payment set status = 'paid'$$,
  '42501', null, 'authenticated cannot update a payment'
);
select throws_ok(
  $$delete from public.payment$$,
  '42501', null, 'authenticated cannot delete a payment'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select count(*) from public.payment$$,
  '42501', null, 'anon cannot read payment at all'
);

-- payment UNIQUEs, foreign key and immutable tenant_id (as postgres) ------------------------------
select tests.clear_authentication();
insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  hold_expires_at, nightly, total_cents, currency, client_request_id
)
select ('00000000-0000-0000-000b-00000000010' || n)::uuid, '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0002-0000000000a2', '00000000-0000-0000-0003-0000000000d2',
  date '2030-02-01' + n * 3, date '2030-02-01' + n * 3 + 1, 1, 'confirmed', null, '[{}]', 5000,
  'EUR', gen_random_uuid()
from pg_catalog.generate_series(1, 4) n;
insert into public.payment (tenant_id, booking_id, stripe_checkout_session_id, amount_cents, currency)
values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-000000000101', 'cs_u1', 5000, 'EUR'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-000000000102', 'cs_u2', 5000, 'EUR');

select throws_ok(
  $$insert into public.payment (tenant_id, booking_id, stripe_checkout_session_id, amount_cents,
    currency) values ('00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000b-000000000103', 'cs_u1', 5000, 'EUR')$$,
  '23505', 'duplicate key value violates unique constraint "payment_stripe_checkout_session_id_key"',
  'a Checkout session belongs to one payment'
);
select throws_ok(
  $$insert into public.payment (tenant_id, booking_id, stripe_checkout_session_id, amount_cents,
    currency) values ('00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000b-000000000101', 'cs_u9', 5000, 'EUR')$$,
  '23505', 'duplicate key value violates unique constraint "payment_booking_id_key"',
  'a booking has one payment'
);
select lives_ok(
  $$update public.payment set stripe_payment_intent_id = 'pi_u1'
    where stripe_checkout_session_id = 'cs_u1'$$,
  'a payment intent id is stored while another payment has none (nulls are distinct)'
);
select throws_ok(
  $$update public.payment set stripe_payment_intent_id = 'pi_u1'
    where stripe_checkout_session_id = 'cs_u2'$$,
  '23505', 'duplicate key value violates unique constraint "payment_stripe_payment_intent_id_key"',
  'a payment intent belongs to one payment'
);
select lives_ok(
  $$update public.payment set stripe_refund_id = 're_u1'
    where stripe_checkout_session_id = 'cs_u1'$$,
  'a refund id is stored while another payment has none (nulls are distinct)'
);
select throws_ok(
  $$update public.payment set stripe_refund_id = 're_u1'
    where stripe_checkout_session_id = 'cs_u2'$$,
  '23505', 'duplicate key value violates unique constraint "payment_stripe_refund_id_key"',
  'a refund belongs to one payment'
);
select bag_eq(
  $$select conname::text from pg_catalog.pg_constraint
    where conrelid = 'public.payment'::regclass and contype = 'u'$$,
  $$values ('payment_stripe_checkout_session_id_key'), ('payment_booking_id_key'),
    ('payment_stripe_payment_intent_id_key'), ('payment_stripe_refund_id_key'),
    ('payment_tenant_id_id_key')$$,
  'payment has exactly the five named UNIQUEs'
);
select throws_ok(
  $$insert into public.payment (tenant_id, booking_id, stripe_checkout_session_id, amount_cents,
    currency) values ('00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-000b-000000000104', 'cs_u4', 5000, 'EUR')$$,
  '23503', null, 'payment_booking_fkey refuses a booking of another tenant'
);
select throws_ok(
  $$update public.payment set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where stripe_checkout_session_id = 'cs_u1'$$,
  '42501', 'tenant_id is immutable', 'payment.tenant_id never changes'
);
select throws_ok(
  $$insert into public.payment (tenant_id, booking_id, stripe_checkout_session_id, amount_cents,
    currency) values ('00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000b-000000000104', 'cs_u4', 5000, 'eur')$$,
  '23514', null, 'a lower-case currency is refused'
);

-- Grants ----------------------------------------------------------------------------------------
select is_empty(
  $$select f from unnest(array[
      'public.unit_bookable(uuid)',
      'public.booking_page(uuid, date, date, integer)',
      'public.request_booking_calendar_refresh(uuid)',
      'public.create_booking_hold(uuid, date, date, integer, uuid)',
      'public.record_booking_checkout(uuid, text)',
      'public.release_booking_hold(uuid)',
      'public.guest_booking(uuid)',
      'public.unit_booking_horizon(uuid)'
    ]) f
    where pg_catalog.has_function_privilege('anon', f, 'execute')
      or not pg_catalog.has_function_privilege('authenticated', f, 'execute')$$,
  'every new public function is for authenticated only, never anon'
);
select is_empty(
  $$select f || ' ' || r from unnest(array[
      'private.quote_stay_raw(uuid, date, date, integer)',
      'private.platform_fee_bps()',
      'private.unit_calendar_fresh_for_booking(uuid)',
      'private.current_guest_id()',
      'private.booking_refusal(uuid, date, date, integer)',
      'private.bookings_enabled()',
      'private.booking_last_check_out(uuid)',
      'private.booking_checkout_item_name(text, date, date)'
    ]) f
    cross join unnest(array['anon', 'authenticated', 'service_role']) r
    where pg_catalog.has_function_privilege(r, f, 'execute')$$,
  'nobody but postgres executes the new private functions'
);

select * from finish();
rollback;
