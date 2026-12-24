-- cancel_booking_by_host against claim_due_transfers under a real race (issue #166, D5): a booking
-- is never both cancelled with a refund and claimed for the host's payout.
-- Case 1, claim first: session a claims the booking and keeps its transaction open; session b's
-- cancel waits on the booking row and, once a commits, sees transfer_status pending and raises
-- P0001 booking_transferred. Case 2, cancel first: session b cancels and keeps its transaction
-- open; session a's claim skips the locked row; after b commits nothing is due any more.
--
-- LANDMINE: as in booking_transfer_concurrent.test.sql, a second session cannot see this test
-- transaction's uncommitted rows, so the fixture is committed through a dblink session ('setup')
-- and removed at the end (and at the start, in case a previous run aborted): the tenants (their
-- bookings, payments, events and members cascade), then the auth users. One tenant per case, so
-- each claim (only_tenant) sees only its own booking. Local Docker only; no real data.

-- The dblink connection string: see booking_concurrent.test.sql.
\getenv dblink_host DBLINK_HOST
\getenv dblink_port DBLINK_PORT
\getenv dblink_password DBLINK_PASSWORD
\if :{?dblink_host} \else \set dblink_host supabase_db_host-issebya \endif
\if :{?dblink_port} \else \set dblink_port 5432 \endif
\if :{?dblink_password} \else \set dblink_password postgres \endif
\set dblink_conn 'host=' :dblink_host ' port=' :dblink_port ' dbname=postgres user=postgres password=' :dblink_password

begin;
create extension if not exists dblink with schema extensions;
select plan(10);

create temp table claims (session text, booking_id uuid) on commit drop;
create temp table cancels (session text, booking_id uuid) on commit drop;

select extensions.dblink_connect('setup', :'dblink_conn');
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id in ('00000000-0000-0000-0000-0000000000cc',
    '00000000-0000-0000-0000-0000000000cd');
  delete from auth.users where id in ('00000000-0000-0000-0000-0000000cc0a1',
    '00000000-0000-0000-0000-0000000cc001')$$
);
-- Two tenants (the user owns C and is staff of D: one owned tenant per user), one unit each and one confirmed, paid booking whose check-out day
-- has come.
select extensions.dblink_exec(
  'setup',
  $$insert into public.tenant (id, name, stripe_account_id, stripe_account_transfers_active) values
    ('00000000-0000-0000-0000-0000000000cc', 'Cancel race claim first', 'acct_race_cc', true),
    ('00000000-0000-0000-0000-0000000000cd', 'Cancel race cancel first', 'acct_race_cd', true);
  select tests.create_user('00000000-0000-0000-0000-0000000cc0a1', 'cancel-race-owner@test.local');
  insert into public.tenant_member (tenant_id, user_id, role) values
    ('00000000-0000-0000-0000-0000000000cc', '00000000-0000-0000-0000-0000000cc0a1', 'owner'),
    ('00000000-0000-0000-0000-0000000000cd', '00000000-0000-0000-0000-0000000cc0a1', 'staff');
  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-0000000000cc', '00000000-0000-0000-0000-0000000000cc',
      'Cancel race property C', 'Europe/Lisbon'),
    ('00000000-0000-0000-0001-0000000000cd', '00000000-0000-0000-0000-0000000000cd',
      'Cancel race property D', 'Europe/Lisbon');
  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
  ) values
    ('00000000-0000-0000-0002-0000000000cc', '00000000-0000-0000-0000-0000000000cc',
      '00000000-0000-0000-0001-0000000000cc', 'room', 'Cancel race unit C', 2, 10000, 'EUR'),
    ('00000000-0000-0000-0002-0000000000cd', '00000000-0000-0000-0000-0000000000cd',
      '00000000-0000-0000-0001-0000000000cd', 'room', 'Cancel race unit D', 2, 10000, 'EUR');
  select tests.create_user('00000000-0000-0000-0000-0000000cc001', 'cancel-race-guest@test.local');
  insert into public.guest (id, user_id, name) values
    ('00000000-0000-0000-0003-0000000cc001', '00000000-0000-0000-0000-0000000cc001', 'Race guest');
  insert into public.booking (
    id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
    nightly, total_cents, platform_fee_cents, currency, client_request_id
  ) values
    ('00000000-0000-0000-000b-0000000cc001', '00000000-0000-0000-0000-0000000000cc',
      '00000000-0000-0000-0002-0000000000cc', '00000000-0000-0000-0003-0000000cc001',
      (now() at time zone 'Europe/Lisbon')::date - 3, (now() at time zone 'Europe/Lisbon')::date - 1,
      2, 'confirmed', '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid()),
    ('00000000-0000-0000-000b-0000000cd001', '00000000-0000-0000-0000-0000000000cd',
      '00000000-0000-0000-0002-0000000000cd', '00000000-0000-0000-0003-0000000cc001',
      (now() at time zone 'Europe/Lisbon')::date - 3, (now() at time zone 'Europe/Lisbon')::date - 1,
      2, 'confirmed', '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid());
  insert into public.payment (
    tenant_id, booking_id, stripe_checkout_session_id, stripe_payment_intent_id,
    stripe_charge_id, amount_cents, currency, status, paid_at
  ) values
    ('00000000-0000-0000-0000-0000000000cc', '00000000-0000-0000-000b-0000000cc001',
      'cs_race_cc1', 'pi_race_cc1', 'ch_race_cc1', 20000, 'EUR', 'paid', now()),
    ('00000000-0000-0000-0000-0000000000cd', '00000000-0000-0000-000b-0000000cd001',
      'cs_race_cd1', 'pi_race_cd1', 'ch_race_cd1', 20000, 'EUR', 'paid', now())$$
);

select extensions.dblink_connect('a', :'dblink_conn');
select extensions.dblink_connect('b', :'dblink_conn');

-- Case 1, claim first --------------------------------------------------------------------------------
select extensions.dblink_exec('a', 'begin');
select extensions.dblink_exec('a', 'set local role service_role');
insert into claims
  select 'a1', booking_id from extensions.dblink(
    'a',
    $$select booking_id from public.claim_due_transfers(10, '00000000-0000-0000-0000-0000000000cc')$$
  ) as t (booking_id uuid);

select extensions.dblink_exec('b', 'begin');
select extensions.dblink_exec(
  'b',
  $$set local request.jwt.claims to
    '{"sub": "00000000-0000-0000-0000-0000000cc0a1", "role": "authenticated"}'$$
);
select extensions.dblink_exec('b', 'set local role authenticated');
select extensions.dblink_send_query(
  'b',
  $$select cancelled_booking_id
    from public.cancel_booking_by_host('00000000-0000-0000-000b-0000000cc001', 'race')$$
);
-- Let b reach the booking row lock a holds.
select pg_sleep(0.5);
select extensions.dblink_exec('a', 'commit');

insert into cancels
  select 'b1', id from extensions.dblink_get_result('b', false) as t (id uuid);
select matches(
  extensions.dblink_error_message('b'),
  'booking_transferred',
  'claim first: the waiting cancel raises booking_transferred once the claim commits'
);
-- Drain the connection and end b's failed transaction.
select * from extensions.dblink_get_result('b', false) as t (id uuid);
select extensions.dblink_exec('b', 'rollback');

select is(
  (select count(*)::integer from claims where session = 'a1'), 1, 'claim first: a claims the booking'
);
select is(
  (select count(*)::integer from cancels where session = 'b1'), 0, 'claim first: b cancels nothing'
);
select results_eq(
  $$select k.status, k.transfer_status, p.status from public.booking k
    join public.payment p on p.booking_id = k.id
    where k.id = '00000000-0000-0000-000b-0000000cc001'$$,
  $$values ('confirmed'::text, 'pending'::text, 'paid'::text)$$,
  'claim first: the booking stays confirmed, its transfer pending and its payment paid'
);

-- Case 2, cancel first -------------------------------------------------------------------------------
select extensions.dblink_exec('b', 'begin');
select extensions.dblink_exec(
  'b',
  $$set local request.jwt.claims to
    '{"sub": "00000000-0000-0000-0000-0000000cc0a1", "role": "authenticated"}'$$
);
select extensions.dblink_exec('b', 'set local role authenticated');
insert into cancels
  select 'b2', id from extensions.dblink(
    'b',
    $$select cancelled_booking_id
      from public.cancel_booking_by_host('00000000-0000-0000-000b-0000000cd001', 'race')$$
  ) as t (id uuid);

select extensions.dblink_exec('a', 'set role service_role');
insert into claims
  select 'a2', booking_id from extensions.dblink(
    'a',
    $$select booking_id from public.claim_due_transfers(10, '00000000-0000-0000-0000-0000000000cd')$$
  ) as t (booking_id uuid);

select extensions.dblink_exec('b', 'commit');
insert into claims
  select 'a3', booking_id from extensions.dblink(
    'a',
    $$select booking_id from public.claim_due_transfers(10, '00000000-0000-0000-0000-0000000000cd')$$
  ) as t (booking_id uuid);

select is(
  (select count(*)::integer from cancels where session = 'b2'), 1, 'cancel first: b cancels'
);
select is(
  (select count(*)::integer from claims where session = 'a2'), 0,
  'cancel first: the claim skips the booking b holds'
);
select is(
  (select count(*)::integer from claims where session = 'a3'), 0,
  'cancel first: after b commits the cancelled booking is not due'
);
select results_eq(
  $$select k.status, k.transfer_status, p.status from public.booking k
    join public.payment p on p.booking_id = k.id
    where k.id = '00000000-0000-0000-000b-0000000cd001'$$,
  $$values ('cancelled'::text, 'none'::text, 'refund_pending'::text)$$,
  'cancel first: the booking is cancelled, never claimed, and its payment refund_pending'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000cd001' and type = 'refund_requested'),
  1, 'cancel first: exactly one refund_requested event'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-0000000cc001'
      and type in ('cancelled', 'refund_requested')),
  0, 'claim first: no cancel or refund event was written'
);

select extensions.dblink_disconnect('b');
select extensions.dblink_disconnect('a');
select extensions.dblink_exec(
  'setup',
  $$delete from public.tenant where id in ('00000000-0000-0000-0000-0000000000cc',
    '00000000-0000-0000-0000-0000000000cd');
  delete from auth.users where id in ('00000000-0000-0000-0000-0000000cc0a1',
    '00000000-0000-0000-0000-0000000cc001')$$
);
select extensions.dblink_disconnect('setup');

select * from finish();
rollback;
