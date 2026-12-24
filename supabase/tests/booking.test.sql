-- public.booking and public.booking_event (issue #160, D2, D5): schema and checks, the UNIQUEs
-- and foreign keys (names pinned for the web app and later slices), the no-overlap exclusion
-- constraint (back-to-back allowed, expired and cancelled never block), the allowed status moves,
-- the frozen columns, the append-only event log, tenant and guest isolation, no direct writes
-- for anon or authenticated, and no delete or truncate of a booking by the service role (issue
-- #194).
begin;
select plan(81);
select tests.seed_two_tenants();

-- A full booking row as jsonb: tenant from the unit, one nightly row per night at 10000 cents, a
-- fresh client_request_id, hold_expires_at 30 minutes ahead for a hold. Override keys with ||.
create function tests.booking_row(
  p_id uuid,
  p_unit uuid,
  p_guest uuid,
  p_start date,
  p_end date,
  p_status text default 'confirmed'
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'id', p_id,
    'tenant_id', pu.tenant_id,
    'property_unit_id', p_unit,
    'guest_id', p_guest,
    'start_date', p_start,
    'end_date', p_end,
    'guests_count', 2,
    'status', p_status,
    'hold_expires_at', case when p_status = 'hold' then now() + interval '30 minutes' end,
    'nightly', coalesce(
      (select pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object('date', d::date, 'price_cents', 10000, 'period', null)
          order by d)
        from pg_catalog.generate_series(p_start, p_end - 1, interval '1 day') d),
      '[]'::jsonb
    ),
    'total_cents', 10000 * greatest(p_end - p_start, 0),
    'platform_fee_cents', 0,
    'currency', 'EUR',
    'client_request_id', gen_random_uuid(),
    'confirmed_at', null,
    'cancelled_at', null,
    'created_at', now(),
    'updated_at', now(),
    'transfer_status', 'none',
    'transfer_failures', 0
  )
  from public.property_unit pu
  where pu.id = p_unit;
$$;

create function tests.insert_booking(p_row jsonb)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.booking
    select * from pg_catalog.jsonb_populate_record(null::public.booking, p_row);
$$;

-- K1: unit A, guest X, confirmed [2030-03-10, 2030-03-13).
select tests.insert_booking(
  tests.booking_row('00000000-0000-0000-000b-0000000000a1', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', '2030-03-10', '2030-03-13')
  || '{"client_request_id": "00000000-0000-0000-000c-0000000000a1"}'
);

-- Schema -------------------------------------------------------------------------------------
select columns_are('public', 'booking', array[
  'id', 'tenant_id', 'property_unit_id', 'guest_id', 'start_date', 'end_date', 'guests_count',
  'status', 'hold_expires_at', 'nightly', 'total_cents', 'platform_fee_cents', 'currency',
  'client_request_id', 'confirmed_at', 'cancelled_at', 'created_at', 'updated_at',
  'transfer_status', 'stripe_transfer_id', 'transfer_amount_cents', 'transfer_claimed_at',
  'transferred_at', 'transfer_last_error', 'transfer_failures'
], 'booking has exactly the columns of issues #160, #165 and #200');
select columns_are('public', 'booking_event', array[
  'id', 'tenant_id', 'booking_id', 'type', 'data', 'created_at'
], 'booking_event has exactly the columns of the issue');

-- Checks -------------------------------------------------------------------------------------
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    '2030-04-01', '2030-04-01'))$$,
  '23514', null, 'an end date equal to the start date is refused'
);
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    '2030-04-01', '2030-04-03') || '{"guests_count": 0}')$$,
  '23514', null, 'zero guests are refused'
);
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    '2030-04-01', '2030-04-03', 'pending'))$$,
  '23514', null, 'an unknown status is refused'
);
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    '2030-04-01', '2030-04-03', 'hold') || '{"hold_expires_at": null}')$$,
  '23514', null, 'a hold without hold_expires_at is refused'
);
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    '2030-04-01', '2030-04-03') || '{"nightly": [{"date": "2030-04-01", "price_cents": 1}]}')$$,
  '23514', null, 'nightly rows that differ from the nights are refused'
);
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    '2030-04-01', '2030-04-03') || '{"total_cents": -1}')$$,
  '23514', null, 'a negative total is refused'
);
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    '2030-04-01', '2030-04-03') || '{"platform_fee_cents": 20001}')$$,
  '23514', null, 'a platform fee above the total is refused'
);
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    '2030-04-01', '2030-04-03') || '{"currency": "eur"}')$$,
  '23514', null, 'a lower case currency is refused'
);

-- UNIQUEs ------------------------------------------------------------------------------------
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    '2030-04-10', '2030-04-12')
    || '{"client_request_id": "00000000-0000-0000-000c-0000000000a1"}')$$,
  '23505',
  'duplicate key value violates unique constraint "booking_guest_id_client_request_id_key"',
  'the same client_request_id of one guest is refused by booking_guest_id_client_request_id_key'
);
select results_eq(
  $$select conname::text collate "C" from pg_catalog.pg_constraint
    where conrelid = 'public.booking'::regclass and contype in ('u', 'x', 'f')
    order by 1$$,
  $$values ('booking_guest_id_client_request_id_key' collate "C"), ('booking_guest_id_fkey'),
    ('booking_id_guest_id_property_unit_id_key'), ('booking_no_overlap'),
    ('booking_stripe_transfer_id_key'), ('booking_tenant_id_fkey'), ('booking_tenant_id_id_key'), ('booking_unit_fkey')$$,
  'booking has its named UNIQUEs, exclusion constraint and foreign keys'
);
select col_is_unique(
  'public', 'booking', array['id', 'guest_id', 'property_unit_id'],
  '(id, guest_id, property_unit_id) is unique (target of review)'
);
select col_is_unique(
  'public', 'booking', array['tenant_id', 'id'],
  '(tenant_id, id) is unique (target of payment and booking_event)'
);

-- Foreign keys -------------------------------------------------------------------------------
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    '2030-04-20', '2030-04-22') || '{"tenant_id": "00000000-0000-0000-0000-00000000000b"}')$$,
  '23503', null, 'a booking whose tenant differs from its unit''s is refused'
);
select throws_like(
  $$delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000a'$$,
  '%"booking_unit_fkey"%',
  'deleting a unit with bookings is refused naming booking_unit_fkey (the web app matches it)'
);

-- Exclusion constraint -----------------------------------------------------------------------
select throws_like(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d2',
    '2030-03-12', '2030-03-15', 'hold'))$$,
  '%"booking_no_overlap"%',
  'an overlapping hold is refused naming booking_no_overlap'
);
select throws_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d2',
    '2030-03-09', '2030-03-11'))$$,
  '23P01', null, 'an overlapping confirmed booking is refused'
);
select lives_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d2',
    '2030-03-07', '2030-03-10'))$$,
  'a stay ending on the start date of another is accepted'
);
select lives_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d2',
    '2030-03-13', '2030-03-16', 'hold'))$$,
  'a stay starting on the end date of another is accepted'
);
select lives_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
      '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
      '2030-05-01', '2030-05-04', 'expired'));
    select tests.insert_booking(tests.booking_row(gen_random_uuid(),
      '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
      '2030-05-02', '2030-05-05', 'cancelled'))$$,
  'an expired and a cancelled booking may overlap'
);
select lives_ok(
  $$select tests.insert_booking(tests.booking_row(gen_random_uuid(),
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d2',
    '2030-05-01', '2030-05-05'))$$,
  'expired and cancelled bookings never block a new booking'
);
-- KB: unit B, guest Y, the same dates as K1.
select lives_ok(
  $$select tests.insert_booking(tests.booking_row('00000000-0000-0000-000b-0000000000b1',
    '00000000-0000-0000-0002-00000000000b', '00000000-0000-0000-0003-0000000000d2',
    '2030-03-10', '2030-03-13'))$$,
  'the same dates on another unit are accepted'
);

-- booking_event ------------------------------------------------------------------------------
select lives_ok(
  $$insert into public.booking_event (tenant_id, booking_id, type, data) values
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-0000000000a1', 'paid',
      '{"amount_cents": 30000}'),
    ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-000b-0000000000b1', 'paid',
      '{}')$$,
  'an event is appended'
);
select throws_ok(
  $$update public.booking_event set data = '{"x": 1}'
    where booking_id = '00000000-0000-0000-000b-0000000000a1'$$,
  '42501', 'booking_event is append-only', 'an event cannot be updated, even by postgres'
);
select throws_ok(
  $$delete from public.booking_event where booking_id = '00000000-0000-0000-000b-0000000000a1'$$,
  '42501', 'booking_event is append-only', 'an event cannot be deleted directly, even by postgres'
);
select throws_ok(
  $$insert into public.booking_event (tenant_id, booking_id, type) values
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-0000000000a1', 'link_sent')$$,
  '23514', null, 'a type outside the list is refused'
);
select throws_ok(
  $$insert into public.booking_event (tenant_id, booking_id, type) values
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-0000000000b1', 'paid')$$,
  '23503', null, 'an event of tenant A cannot name a booking of tenant B'
);
select is_empty(
  $$select r.role, p.priv
    from (values ('service_role'), ('authenticated'), ('anon')) r (role)
    cross join (values ('UPDATE'), ('DELETE'), ('TRUNCATE')) p (priv)
    where pg_catalog.has_table_privilege(r.role, 'public.booking_event', p.priv)$$,
  'no role may update, delete or truncate booking_event'
);
select is_empty(
  $$select r.role, p.priv
    from (values ('service_role'), ('authenticated'), ('anon')) r (role)
    cross join (values ('DELETE'), ('TRUNCATE')) p (priv)
    where pg_catalog.has_table_privilege(r.role, 'public.booking', p.priv)$$,
  'no role may delete or truncate booking'
);
set local role service_role;
select throws_ok(
  $$delete from public.booking where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '42501', null, 'the service role cannot delete a booking'
);
reset role;
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000000a1'),
  1, 'the events of the booking are still there'
);

-- Status moves -------------------------------------------------------------------------------
-- One booking per move, in June 2030; M1 starts with an old updated_at.
select tests.insert_booking(
  tests.booking_row('00000000-0000-0000-000b-0000000000e1', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', '2030-06-01', '2030-06-02', 'hold')
  || '{"created_at": "2000-01-01T00:00:00Z", "updated_at": "2000-01-01T00:00:00Z"}'
);
select tests.insert_booking(
  tests.booking_row('00000000-0000-0000-000b-0000000000e2', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', '2030-06-03', '2030-06-04', 'hold'));
select tests.insert_booking(
  tests.booking_row('00000000-0000-0000-000b-0000000000e3', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', '2030-06-05', '2030-06-06', 'hold'));
select tests.insert_booking(
  tests.booking_row('00000000-0000-0000-000b-0000000000e4', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', '2030-06-07', '2030-06-08', 'expired'));
select tests.insert_booking(
  tests.booking_row('00000000-0000-0000-000b-0000000000e5', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', '2030-06-09', '2030-06-10'));
select tests.insert_booking(
  tests.booking_row('00000000-0000-0000-000b-0000000000f1', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', '2030-07-01', '2030-07-02'));
select tests.insert_booking(
  tests.booking_row('00000000-0000-0000-000b-0000000000f2', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', '2030-07-03', '2030-07-04', 'expired'));
select tests.insert_booking(
  tests.booking_row('00000000-0000-0000-000b-0000000000f3', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', '2030-07-05', '2030-07-06', 'cancelled'));
-- F4 expired [2030-08-01, 2030-08-04), then a new hold over part of it.
select tests.insert_booking(
  tests.booking_row('00000000-0000-0000-000b-0000000000f4', '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d1', '2030-08-01', '2030-08-04', 'expired'));
select tests.insert_booking(
  tests.booking_row(gen_random_uuid(), '00000000-0000-0000-0002-00000000000a',
    '00000000-0000-0000-0003-0000000000d2', '2030-08-02', '2030-08-05', 'hold'));

select lives_ok(
  $$update public.booking set status = 'confirmed', confirmed_at = now()
    where id = '00000000-0000-0000-000b-0000000000e1'$$,
  'hold -> confirmed is allowed'
);
select lives_ok(
  $$update public.booking set status = 'expired' where id = '00000000-0000-0000-000b-0000000000e2'$$,
  'hold -> expired is allowed'
);
select lives_ok(
  $$update public.booking set status = 'cancelled', cancelled_at = now()
    where id = '00000000-0000-0000-000b-0000000000e3'$$,
  'hold -> cancelled is allowed'
);
select lives_ok(
  $$update public.booking set status = 'confirmed', confirmed_at = now()
    where id = '00000000-0000-0000-000b-0000000000e4'$$,
  'expired -> confirmed is allowed'
);
select lives_ok(
  $$update public.booking set status = 'cancelled', cancelled_at = now()
    where id = '00000000-0000-0000-000b-0000000000e5'$$,
  'confirmed -> cancelled is allowed'
);
select is(
  (select updated_at from public.booking where id = '00000000-0000-0000-000b-0000000000e1'),
  now(),
  'updated_at moves on a status update'
);
select throws_ok(
  $$update public.booking set status = 'hold', hold_expires_at = now() + interval '1 hour'
    where id = '00000000-0000-0000-000b-0000000000f1'$$,
  '23514', 'booking status cannot move from confirmed to hold', 'confirmed -> hold is refused'
);
select throws_ok(
  $$update public.booking set status = 'expired' where id = '00000000-0000-0000-000b-0000000000f1'$$,
  '23514', null, 'confirmed -> expired is refused'
);
select throws_ok(
  $$update public.booking set status = 'hold', hold_expires_at = now() + interval '1 hour'
    where id = '00000000-0000-0000-000b-0000000000f2'$$,
  '23514', null, 'expired -> hold is refused'
);
select throws_ok(
  $$update public.booking set status = 'cancelled' where id = '00000000-0000-0000-000b-0000000000f2'$$,
  '23514', null, 'expired -> cancelled is refused'
);
select throws_ok(
  $$update public.booking set status = 'confirmed' where id = '00000000-0000-0000-000b-0000000000f3'$$,
  '23514', null, 'cancelled -> confirmed is refused'
);
select throws_ok(
  $$update public.booking set status = 'hold', hold_expires_at = now() + interval '1 hour'
    where id = '00000000-0000-0000-000b-0000000000f3'$$,
  '23514', null, 'cancelled -> hold is refused'
);
select lives_ok(
  $$update public.booking set confirmed_at = now()
    where id = '00000000-0000-0000-000b-0000000000f1'$$,
  'an update that keeps the status is allowed'
);
select throws_like(
  $$update public.booking set status = 'confirmed', confirmed_at = now()
    where id = '00000000-0000-0000-000b-0000000000f4'$$,
  '%"booking_no_overlap"%',
  'expired -> confirmed over a newer overlapping hold is refused by booking_no_overlap'
);

-- Frozen columns -----------------------------------------------------------------------------
select throws_ok(
  $$update public.booking set property_unit_id = '00000000-0000-0000-0002-00000000000b'
    where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '23514', 'booking dates and price never change; a change of dates is a new booking',
  'property_unit_id never changes'
);
select throws_ok(
  $$update public.booking set guest_id = '00000000-0000-0000-0003-0000000000d2'
    where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '23514', null, 'guest_id never changes'
);
select throws_ok(
  $$update public.booking set start_date = '2030-03-11'
    where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '23514', null, 'start_date never changes'
);
select throws_ok(
  $$update public.booking set end_date = '2030-03-14'
    where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '23514', null, 'end_date never changes'
);
select throws_ok(
  $$update public.booking set nightly = '[1, 2, 3]'
    where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '23514', null, 'nightly never changes'
);
select throws_ok(
  $$update public.booking set total_cents = 1 where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '23514', null, 'total_cents never changes'
);
select throws_ok(
  $$update public.booking set platform_fee_cents = 1
    where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '23514', null, 'platform_fee_cents never changes'
);
select throws_ok(
  $$update public.booking set currency = 'USD' where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '23514', null, 'currency never changes'
);
select throws_ok(
  $$update public.booking set client_request_id = gen_random_uuid()
    where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '23514', null, 'client_request_id never changes'
);
select throws_ok(
  $$update public.booking set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '42501', 'tenant_id is immutable', 'tenant_id never changes'
);

-- Isolation ----------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  (select count(*)::integer from public.booking where id = '00000000-0000-0000-000b-0000000000a1'),
  1, 'owner A reads a booking of tenant A'
);
select is(
  (select count(*)::integer from public.booking where id = '00000000-0000-0000-000b-0000000000b1'),
  0, 'owner A reads no booking of tenant B'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000000a1'),
  1, 'owner A reads the events of tenant A'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000000b1'),
  0, 'owner A reads no event of tenant B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  (select count(*)::integer from public.booking where id = '00000000-0000-0000-000b-0000000000a1'),
  1, 'staff A reads a booking of tenant A'
);
select is(
  (select count(*)::integer from public.booking where tenant_id = '00000000-0000-0000-0000-00000000000b'),
  0, 'staff A reads no booking of tenant B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select count(*)::integer from public.booking where id = '00000000-0000-0000-000b-0000000000a1'),
  1, 'guest X reads their own booking'
);
select is(
  (select count(*)::integer from public.booking
    where guest_id = '00000000-0000-0000-0003-0000000000d2'),
  0, 'guest X reads no booking of guest Y'
);
select is(
  (select count(*)::integer from public.booking_event), 0, 'guest X reads no booking event'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is(
  (select count(*)::integer from public.booking), 0, 'a stranger reads no booking'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$select count(*) from public.booking$$, '42501', null, 'anon cannot select booking'
);
select throws_ok(
  $$select count(*) from public.booking_event$$, '42501', null,
  'anon cannot select booking_event'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select is(
  (select count(*)::integer from public.booking), 0, 'the agent token reads no booking'
);
select is(
  (select count(*)::integer from public.booking_event), 0, 'the agent token reads no event'
);

-- No direct writes ---------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.booking (tenant_id, property_unit_id, guest_id, start_date, end_date,
      guests_count, status, nightly, total_cents, currency, client_request_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0003-0000000000d1', '2030-09-01', '2030-09-02', 1, 'confirmed',
      '[{}]', 0, 'EUR', gen_random_uuid())$$,
  '42501', null, 'owner A cannot insert a booking'
);
select throws_ok(
  $$update public.booking set confirmed_at = now()
    where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '42501', null, 'owner A cannot update a booking'
);
select throws_ok(
  $$delete from public.booking where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '42501', null, 'owner A cannot delete a booking'
);
select throws_ok(
  $$insert into public.booking_event (tenant_id, booking_id, type) values
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000b-0000000000a1', 'paid')$$,
  '42501', null, 'owner A cannot insert a booking event'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$insert into public.booking (tenant_id, property_unit_id, guest_id, start_date, end_date,
      guests_count, status, nightly, total_cents, currency, client_request_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0003-0000000000d1', '2030-09-01', '2030-09-02', 1, 'confirmed',
      '[{}]', 0, 'EUR', gen_random_uuid())$$,
  '42501', null, 'guest X cannot insert a booking'
);
select throws_ok(
  $$update public.booking set status = 'cancelled'
    where id = '00000000-0000-0000-000b-0000000000a1'$$,
  '42501', null, 'guest X cannot update their booking'
);

select tests.authenticate_as_anon();
select throws_ok(
  $$insert into public.booking (tenant_id, property_unit_id, guest_id, start_date, end_date,
      guests_count, status, nightly, total_cents, currency, client_request_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
      '00000000-0000-0000-0003-0000000000d1', '2030-09-01', '2030-09-02', 1, 'confirmed',
      '[{}]', 0, 'EUR', gen_random_uuid())$$,
  '42501', null, 'anon cannot insert a booking'
);

-- Offboarding --------------------------------------------------------------------------------
-- A tenant delete cascades through property -> property_unit and booking despite the restrict of
-- booking_unit_fkey, and the cascade-fired delete passes the append-only guard of booking_event.
select tests.clear_authentication();
select lives_ok(
  $$delete from public.tenant where id = '00000000-0000-0000-0000-00000000000a'$$,
  'deleting tenant A with bookings and events works'
);
select is(
  (select count(*)::integer from public.booking
    where tenant_id = '00000000-0000-0000-0000-00000000000a')
  + (select count(*)::integer from public.booking_event
    where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  0, 'the bookings and events of tenant A are gone'
);
-- The service role (the fixtures' tenant cleanup) cannot delete a booking but still deletes a
-- tenant: the FK cascade runs with the table owner's rights.
set local role service_role;
select lives_ok(
  $$delete from public.tenant where id = '00000000-0000-0000-0000-00000000000b'$$,
  'the service role deletes tenant B with bookings and events'
);
reset role;
select is(
  (select count(*)::integer from public.booking
    where tenant_id = '00000000-0000-0000-0000-00000000000b')
  + (select count(*)::integer from public.booking_event
    where tenant_id = '00000000-0000-0000-0000-00000000000b'),
  0, 'the bookings and events of tenant B are gone'
);

select * from finish();
rollback;
