-- iCal conflict alert and host cancel with a full refund (issues #166, #210, D5, D7):
-- booking_conflict (partial unique index booking_conflict_open_or_kept_key, RLS, final
-- resolutions), the conflict step of sync_blocked_dates (overlap '[)', confirmed bookings only,
-- echoes of our export only with an export fetch between booking and block, this unit's own-export
-- UIDs never imported, block_removed, a returning block reopens), the payment conflict alert
-- trigger, cancel_booking_by_host (cancel email at cancel time), keep_booking_despite_conflict,
-- record_booking_refund's email, claim_stale_refunds, outbox_booking_conflict_email, grants and
-- tenant isolation.
begin;
select plan(84);
select tests.seed_two_tenants();

-- Applies events to a feed at its current sync_version.
create function tests.sync_feed(p_feed_id uuid, p_events jsonb)
returns table (status text, upserted integer, deleted integer, conflicts integer, echoes integer)
language sql
volatile
set search_path = ''
as $$
  select * from public.sync_blocked_dates(
    p_feed_id, p_events, null, null,
    (select f.sync_version from public.ical_feed f where f.id = p_feed_id)
  );
$$;
-- The tests schema grants usage to anon and authenticated only; this transaction is rolled back.
grant usage on schema tests to service_role;
grant execute on function tests.sync_feed(uuid, jsonb) to service_role;

-- Structure ---------------------------------------------------------------------------------------
select has_table('public', 'booking_conflict', 'table booking_conflict exists');
select ok(
  (select i.indisunique and i.indpred is not null from pg_index i
    where i.indexrelid = 'public.booking_conflict_open_or_kept_key'::regclass
      and i.indrelid = 'public.booking_conflict'::regclass),
  'booking_conflict_open_or_kept_key is a partial unique index'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.booking_conflict'::regclass),
  'booking_conflict has RLS enabled'
);
select has_trigger(
  'public', 'booking_conflict', 'booking_conflict_tenant_id_immutable',
  'booking_conflict has its tenant_id immutability trigger'
);

-- Fixture -----------------------------------------------------------------------------------------
-- Unit A of tenant A, guest X. Feed A (airbnb, seeded) and feed A2 (vrbo).
-- k1 confirmed 2030-03-10..15, paid; k2 live hold 2030-04-10..12; k3 confirmed 2030-05-10..14,
-- paid; k4 confirmed 2030-06-10..13 (no payment); k5 confirmed, transfer pending; k6 confirmed,
-- transferred; k8 expired with a refund_pending payment (a late payment refund); k9 confirmed
-- 2030-09-10..12.
insert into public.ical_feed (id, tenant_id, property_unit_id, source, url, next_sync_at) values
  ('00000000-0000-0000-0009-0000000000a2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', 'vrbo', 'https://www.vrbo.com/a2.ics?s=secret-a2',
    '2100-01-01 00:00:00+00');

insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  hold_expires_at, nightly, total_cents, platform_fee_cents, currency, client_request_id,
  transfer_status, transfer_amount_cents, transfer_claimed_at, stripe_transfer_id, transferred_at
)
select v.id::uuid, '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0003-0000000000d1', v.s::date, v.e::date, 2, v.status, v.hold,
  (select jsonb_agg('{}'::jsonb) from generate_series(1, v.e::date - v.s::date)), 20000, 2000,
  'EUR', gen_random_uuid(), v.ts, v.tamount, v.tclaimed, v.tid, v.tat
from (values
  ('00000000-0000-0000-000c-000000000001', '2030-03-10', '2030-03-15', 'confirmed',
    null::timestamptz, 'none', null::bigint, null::timestamptz, null, null::timestamptz),
  ('00000000-0000-0000-000c-000000000002', '2030-04-10', '2030-04-12', 'hold',
    now() + interval '30 minutes', 'none', null, null, null, null),
  ('00000000-0000-0000-000c-000000000003', '2030-05-10', '2030-05-14', 'confirmed',
    null, 'none', null, null, null, null),
  ('00000000-0000-0000-000c-000000000004', '2030-06-10', '2030-06-13', 'confirmed',
    null, 'none', null, null, null, null),
  ('00000000-0000-0000-000c-000000000005', '2030-07-10', '2030-07-12', 'confirmed',
    null, 'pending', 18000, now(), null, null),
  ('00000000-0000-0000-000c-000000000006', '2030-08-10', '2030-08-12', 'confirmed',
    null, 'transferred', 18000, now(), 'tr_k6', now()),
  ('00000000-0000-0000-000c-000000000008', '2030-11-10', '2030-11-12', 'expired',
    null, 'none', null, null, null, null),
  ('00000000-0000-0000-000c-000000000009', '2030-09-10', '2030-09-12', 'confirmed',
    null, 'none', null, null, null, null)
) as v (id, s, e, status, hold, ts, tamount, tclaimed, tid, tat);

insert into public.payment (
  id, tenant_id, booking_id, stripe_checkout_session_id, stripe_payment_intent_id,
  stripe_charge_id, amount_cents, currency, status, paid_at
) values
  ('00000000-0000-0000-000d-000000000001', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000c-000000000001', 'cs_c1', 'pi_c1', 'ch_c1', 20000, 'EUR', 'paid', now()),
  ('00000000-0000-0000-000d-000000000003', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000c-000000000003', 'cs_c3', 'pi_c3', 'ch_c3', 20000, 'EUR', 'paid', now()),
  ('00000000-0000-0000-000d-000000000008', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000c-000000000008', 'cs_c8', 'pi_c8', 'ch_c8', 20000, 'EUR',
    'refund_pending', now());

-- Detection ---------------------------------------------------------------------------------------
-- c-over overlaps k1 in part; c-before ends on k1's check-in day and c-after starts on its
-- check-out day; c-hold overlaps the live hold k2; c-echo has exactly k3's dates and is first seen
-- after unit A's export was fetched, which was after k3 was created; the own-export UID has k1's
-- dates. now() is constant in this transaction, so the order is set explicitly.
update public.booking set created_at = now() - interval '2 hours'
  where id = '00000000-0000-0000-000c-000000000003';
update public.property_unit set ical_export_last_fetched_at = now() - interval '1 hour'
  where id = '00000000-0000-0000-0002-00000000000a';
create temporary table feed_a_events on commit drop as
  select '[{"uid":"c-over","start":"2030-03-12","end":"2030-03-17"},
    {"uid":"c-before","start":"2030-03-08","end":"2030-03-10"},
    {"uid":"c-after","start":"2030-03-15","end":"2030-03-18"},
    {"uid":"c-hold","start":"2030-04-10","end":"2030-04-11"},
    {"uid":"c-echo","start":"2030-05-10","end":"2030-05-14"},
    {"uid":"booking-00000000-0000-0000-000c-000000000001@host-issebya",
      "start":"2030-03-10","end":"2030-03-15"}]'::jsonb as events;
grant select on feed_a_events to service_role;

set local role service_role;
select results_eq(
  $$select * from tests.sync_feed('00000000-0000-0000-0009-00000000000a',
    (select events from feed_a_events))$$,
  $$values ('applied'::text, 5, 1, 1, 1)$$,
  'the first apply upserts five foreign events, deletes uid-a, finds one conflict and one echo'
);
reset role;

select results_eq(
  $$select booking_id, ical_feed_id, ical_uid, start_date, end_date, resolution
    from public.booking_conflict$$,
  $$values ('00000000-0000-0000-000c-000000000001'::uuid,
    '00000000-0000-0000-0009-00000000000a'::uuid, 'c-over'::text, '2030-03-12'::date,
    '2030-03-17'::date, null::text)$$,
  'one open conflict: the partial overlap of k1 (no back-to-back block, no hold, no echo)'
);
select results_eq(
  $$select e.data - 'first_seen_at', e.data ? 'first_seen_at' from public.booking_event e
    where e.booking_id = '00000000-0000-0000-000c-000000000001' and e.type = 'conflict'$$,
  $$select pg_catalog.jsonb_build_object('ical_feed_id', '00000000-0000-0000-0009-00000000000a',
      'source', 'airbnb', 'booking_conflict_id', c.id), true
    from public.booking_conflict c where c.ical_uid = 'c-over'$$,
  'one booking_event conflict {ical_feed_id, source, first_seen_at, booking_conflict_id}'
);
select results_eq(
  $$select kind, dedupe_key, payload from public.outbox where kind = 'host_booking_conflict'$$,
  $$select 'host_booking_conflict'::text, 'booking-conflict-' || c.id,
      pg_catalog.jsonb_build_object('booking_id', c.booking_id, 'booking_conflict_id', c.id)
    from public.booking_conflict c where c.ical_uid = 'c-over'$$,
  'one host_booking_conflict outbox row with key booking-conflict-<id>'
);
select is(
  (select count(*)::integer from public.blocked_date where ical_uid like '%@host-issebya'),
  0, 'an own-export UID is never imported'
);

set local role service_role;
select results_eq(
  $$select * from tests.sync_feed('00000000-0000-0000-0009-00000000000a',
    (select events from feed_a_events))$$,
  $$values ('applied'::text, 0, 0, 0, 1)$$,
  'a re-apply of the same events finds no new conflict and still counts the echo'
);
select results_eq(
  $$select * from public.sync_blocked_dates('00000000-0000-0000-0009-00000000000a',
    (select events from feed_a_events), null, null, 0)$$,
  $$values ('stale'::text, 0, 0, 0, 0)$$,
  'a stale apply returns zero counts'
);
reset role;
select is(
  (select count(*)::integer from public.booking_conflict), 1, 're-apply: still one conflict'
);
select is(
  (select count(*)::integer from public.booking_event where type = 'conflict'), 1,
  're-apply: still one conflict event'
);
select is(
  (select count(*)::integer from public.outbox where kind = 'host_booking_conflict'), 1,
  're-apply: still one outbox row'
);

-- Exact dates, but the last export fetch before the block was first seen predates the booking:
-- the other platform cannot have imported it, so a real conflict, not an echo.
update public.blocked_date
  set export_fetched_at = (select created_at from public.booking
    where id = '00000000-0000-0000-000c-000000000003') - interval '1 hour'
  where ical_uid = 'c-echo';
-- A row of our own export stored before: deleted by the next apply.
insert into public.blocked_date (
  tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
) values (
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0009-00000000000a',
  'booking-00000000-0000-0000-000c-000000000001@host-issebya', '2030-03-10', '2030-03-15'
);
set local role service_role;
select results_eq(
  $$select * from tests.sync_feed('00000000-0000-0000-0009-00000000000a',
    (select events from feed_a_events))$$,
  $$values ('applied'::text, 0, 1, 1, 0)$$,
  'exact dates with no export fetch after the booking are a conflict; the stored own-export row is deleted'
);
reset role;
select is(
  (select count(*)::integer from public.booking_conflict
    where booking_id = '00000000-0000-0000-000c-000000000003' and ical_uid = 'c-echo'
      and resolved_at is null),
  1, 'k3 has an open conflict for c-echo'
);
select is(
  (select count(*)::integer from public.blocked_date where ical_uid like '%@host-issebya'),
  0, 'no own-export row is left'
);
select is(
  (select count(*)::integer from public.booking_conflict
    where booking_id in ('00000000-0000-0000-000c-000000000002')),
  0, 'a hold is never a conflict'
);

-- Feed A2 over k9, then feed A without c-over: only feed A's conflict of c-over is resolved.
set local role service_role;
select results_eq(
  $$select * from tests.sync_feed('00000000-0000-0000-0009-0000000000a2',
    '[{"uid":"f2-over","start":"2030-09-11","end":"2030-09-13"}]'::jsonb)$$,
  $$values ('applied'::text, 1, 0, 1, 0)$$,
  'feed A2 finds its own conflict over k9'
);
select results_eq(
  $$select status, conflicts from tests.sync_feed('00000000-0000-0000-0009-00000000000a',
    (select pg_catalog.jsonb_path_query_array(events, '$[*] ? (@.uid != "c-over")')
      from feed_a_events))$$,
  $$values ('applied'::text, 0)$$,
  'feed A applied without c-over'
);
reset role;
select results_eq(
  $$select ical_uid, resolution, resolved_at is not null from public.booking_conflict
    order by ical_uid$$,
  $$values ('c-echo'::text, null::text, false), ('c-over', 'block_removed', true),
    ('f2-over', null, false)$$,
  'the removed block''s conflict is block_removed; the other feed''s and the kept block''s stay open'
);

set local role service_role;
select results_eq(
  $$select status, conflicts from tests.sync_feed('00000000-0000-0000-0009-00000000000a',
    (select events from feed_a_events))$$,
  $$values ('applied'::text, 1)$$,
  're-adding c-over opens a new conflict (#210)'
);
select results_eq(
  $$select status, conflicts from tests.sync_feed('00000000-0000-0000-0009-00000000000a',
    (select events from feed_a_events))$$,
  $$values ('applied'::text, 0)$$,
  'a re-apply with c-over still present opens nothing more'
);
reset role;
select results_eq(
  $$select resolution from public.booking_conflict where ical_uid = 'c-over'
    order by detected_at, resolution nulls last$$,
  $$values ('block_removed'::text), (null::text)$$,
  'the old conflict stays block_removed and a second, open one exists'
);
select is(
  (select count(*)::integer from public.outbox
    where kind = 'host_booking_conflict' and payload->>'booking_id' = '00000000-0000-0000-000c-000000000001'),
  2, 'the returning block alerts once more'
);
select is(
  (select count(*)::integer from public.booking_event
    where type = 'conflict' and booking_id = '00000000-0000-0000-000c-000000000001'),
  2, 'the returning block logs one more conflict event'
);
select throws_ok(
  $$insert into public.booking_conflict (
      tenant_id, booking_id, ical_feed_id, ical_uid, start_date, end_date
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000c-000000000001',
      '00000000-0000-0000-0009-00000000000a', 'c-over', '2030-03-12', '2030-03-17')$$,
  '23505',
  'duplicate key value violates unique constraint "booking_conflict_open_or_kept_key"',
  'the partial unique index refuses a second open conflict for one booking, feed and UID'
);

-- Payment conflict alerts -------------------------------------------------------------------------
insert into public.booking_event (tenant_id, booking_id, type, data) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000c-000000000004', 'conflict',
    '{"reason": "payment_mismatch"}');
select results_eq(
  $$select o.dedupe_key, o.payload from public.outbox o
    where o.dedupe_key like 'booking-conflict-event-%'$$,
  $$select 'booking-conflict-event-' || e.id,
      pg_catalog.jsonb_build_object('booking_id', e.booking_id, 'booking_event_id', e.id)
    from public.booking_event e
    where e.booking_id = '00000000-0000-0000-000c-000000000004' and e.type = 'conflict'$$,
  'a payment conflict event queues one alert; iCal conflict events (no reason) queue none here'
);

-- outbox_booking_conflict_email ---------------------------------------------------------------------
set local role service_role;
select results_eq(
  $$select * from public.outbox_booking_conflict_email('00000000-0000-0000-000c-000000000009',
    (select id from public.booking_conflict where ical_uid = 'f2-over'))$$,
  $$values ('confirmed'::text, true, 'vrbo'::text, '2030-09-11'::date, '2030-09-13'::date,
    null::text, false)$$,
  'the iCal conflict email context: open, source and block dates'
);
select results_eq(
  $$select * from public.outbox_booking_conflict_email('00000000-0000-0000-000c-000000000001',
    (select id from public.booking_conflict
      where ical_uid = 'c-over' and resolution = 'block_removed'))$$,
  $$values ('confirmed'::text, false, 'airbnb'::text, '2030-03-12'::date, '2030-03-17'::date,
    null::text, false)$$,
  'a resolved conflict is not open'
);
select results_eq(
  $$select * from public.outbox_booking_conflict_email('00000000-0000-0000-000c-000000000004',
    null, (select id from public.booking_event
      where booking_id = '00000000-0000-0000-000c-000000000004' and type = 'conflict'))$$,
  $$values ('confirmed'::text, true, null::text, null::date, null::date,
    'payment_mismatch'::text, false)$$,
  'the payment conflict email context: reason and late_hold'
);
reset role;

-- cancel_booking_by_host --------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000003', ' no ')$$,
  $$values ('00000000-0000-0000-000c-000000000003'::uuid,
    '00000000-0000-0000-000d-000000000003'::uuid)$$,
  'staff of A cancels k3 and gets its booking and payment ids'
);
select tests.clear_authentication();
select results_eq(
  $$select status, cancelled_at is not null from public.booking
    where id = '00000000-0000-0000-000c-000000000003'$$,
  $$values ('cancelled'::text, true)$$,
  'k3 is cancelled with cancelled_at'
);
select is(
  (select status from public.payment where id = '00000000-0000-0000-000d-000000000003'),
  'refund_pending', 'k3''s payment is refund_pending'
);
select results_eq(
  $$select type, data from public.booking_event
    where booking_id = '00000000-0000-0000-000c-000000000003'
      and type in ('cancelled', 'refund_requested') order by id$$,
  $$values ('cancelled'::text, '{"by": "host", "user_id": "00000000-0000-0000-0000-0000000000a2",
      "reason": "no"}'::jsonb),
    ('refund_requested', '{"payment_intent_id": "pi_c3", "amount_cents": 20000,
      "currency": "EUR", "by": "host", "reason": "host_cancelled"}'::jsonb)$$,
  'k3 logs cancelled {by: host} and refund_requested {by: host, reason: host_cancelled}'
);
select is(
  (select resolution from public.booking_conflict where ical_uid = 'c-echo'),
  'cancelled_and_refunded', 'k3''s open conflict is cancelled_and_refunded'
);
select is(
  (select bookings::text from public.ical_export('token-unit-a')) like '%000c-000000000003%',
  false, 'the cancelled booking leaves the export'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000003', null)$$,
  $$values ('00000000-0000-0000-000c-000000000003'::uuid,
    '00000000-0000-0000-000d-000000000003'::uuid)$$,
  'a second cancel returns the same ids'
);
select tests.clear_authentication();
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000c-000000000003'
      and type in ('cancelled', 'refund_requested')),
  2, 'a second cancel adds no event'
);

-- The owner frees k1's nights.
select is(
  (select count(*)::integer from private.unit_busy_rows(
    '00000000-0000-0000-0002-00000000000a', '2030-03-10', '2030-03-12')),
  1, 'k1''s first nights are busy from the booking alone'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select lives_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000001', null)$$,
  'the owner of A cancels k1'
);
select tests.clear_authentication();
select is(
  (select count(*)::integer from private.unit_busy_rows(
    '00000000-0000-0000-0002-00000000000a', '2030-03-10', '2030-03-12')),
  0, 'a cancelled booking frees its nights at once'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000004', null)$$,
  '42501', null, 'the owner of B cannot cancel a booking of A'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000004', null)$$,
  '42501', null, 'the booking''s guest cannot cancel it here'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select throws_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000004', null)$$,
  '42501', null, 'a stranger cannot cancel'
);
select throws_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-0000000000ff', null)$$,
  '42501', null, 'an unknown booking looks like a foreign one'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000004', null)$$,
  '42501', null, 'anon cannot execute cancel_booking_by_host'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.cancel_booking_by_host(null, null)$$,
  '22004', null, 'a null booking id is refused'
);
select throws_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000005', null)$$,
  'P0001', 'booking_transferred', 'a booking whose transfer is pending cannot be cancelled'
);
select throws_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000006', null)$$,
  'P0001', 'booking_transferred', 'a transferred booking cannot be cancelled'
);
select throws_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000c-000000000002', null)$$,
  'P0001', 'booking_not_confirmed', 'a hold cannot be cancelled here'
);
select tests.clear_authentication();
select results_eq(
  $$select id, status from public.booking
    where id in ('00000000-0000-0000-000c-000000000002', '00000000-0000-0000-000c-000000000004',
      '00000000-0000-0000-000c-000000000005', '00000000-0000-0000-000c-000000000006')
    order by id$$,
  $$values ('00000000-0000-0000-000c-000000000002'::uuid, 'hold'::text),
    ('00000000-0000-0000-000c-000000000004', 'confirmed'),
    ('00000000-0000-0000-000c-000000000005', 'confirmed'),
    ('00000000-0000-0000-000c-000000000006', 'confirmed')$$,
  'refused cancels change nothing'
);

-- Cancel and the sweeper --------------------------------------------------------------------------
set local role service_role;
select is(
  (select count(*)::integer from public.claim_unsettled_bookings(200)
    where booking_id = '00000000-0000-0000-000c-000000000003'),
  0, 'claim_unsettled_bookings does not refund the host-cancelled booking a second time'
);
select is(
  (select count(*)::integer from public.claim_stale_refunds(200)), 0,
  'a fresh refund_pending payment is not re-sent'
);
reset role;
alter table public.payment disable trigger payment_set_updated_at;
update public.payment set updated_at = now() - interval '11 minutes'
  where id in ('00000000-0000-0000-000d-000000000003', '00000000-0000-0000-000d-000000000008');
alter table public.payment enable trigger payment_set_updated_at;
insert into public.booking_event (tenant_id, booking_id, type, data) values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000c-000000000008',
    'payment_failed', '{"reason": "refund_failed"}');
set local role service_role;
select results_eq(
  $$select booking_id, resends from public.claim_stale_refunds(200)$$,
  $$values ('00000000-0000-0000-000c-000000000003'::uuid, 1)$$,
  'a refund_pending payment older than 10 minutes is re-sent; one that failed for good is not'
);
reset role;
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000c-000000000003' and type = 'refund_requested'),
  1, 'exactly one refund_requested event for k3'
);

-- record_booking_refund's email -------------------------------------------------------------------
set local role service_role;
select is(
  public.record_booking_refund('00000000-0000-0000-000d-000000000003', 're_c3'), 'refunded',
  'the host-cancelled payment is refunded'
);
select is(
  public.record_booking_refund('00000000-0000-0000-000d-000000000008', 're_c8'), 'refunded',
  'the late payment is refunded'
);
select is(
  public.record_booking_refund('00000000-0000-0000-000d-000000000003', 're_c3'), 'already_refunded',
  'a second record is already_refunded'
);
reset role;
select results_eq(
  $$select kind, dedupe_key from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000c-000000000003'
      and kind like 'guest_%' order by kind$$,
  $$values ('guest_booking_cancelled'::text,
    'booking-cancelled-00000000-0000-0000-000c-000000000003'::text),
    ('guest_booking_refunded', 'booking-refunded-00000000-0000-0000-000c-000000000003')$$,
  'a host cancellation queued guest_booking_cancelled at cancel time; the refund queues guest_booking_refunded (#210)'
);
select results_eq(
  $$select kind from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000c-000000000008'$$,
  $$values ('guest_booking_refunded'::text)$$,
  'a late payment refund still queues guest_booking_refunded'
);

-- keep_booking_despite_conflict -------------------------------------------------------------------
create temporary table conflict_ids on commit drop as
  select ical_uid, id from public.booking_conflict;
grant select on conflict_ids to authenticated;
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select throws_ok(
  $$select public.keep_booking_despite_conflict(
    (select id from conflict_ids where ical_uid = 'f2-over'))$$,
  '42501', null, 'the owner of B cannot keep a conflict of A'
);
select throws_ok(
  $$select public.keep_booking_despite_conflict('00000000-0000-0000-000c-0000000000ff')$$,
  '42501', null, 'an unknown conflict looks like a foreign one'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  public.keep_booking_despite_conflict(
    (select id from public.booking_conflict where ical_uid = 'f2-over')),
  true, 'staff of A keeps the booking'
);
select is(
  public.keep_booking_despite_conflict(
    (select id from public.booking_conflict where ical_uid = 'f2-over')),
  false, 'a second keep changes nothing'
);
select throws_ok(
  $$select public.keep_booking_despite_conflict(null)$$, '22004', null, 'a null conflict id is refused'
);
select tests.clear_authentication();
select results_eq(
  $$select resolution, resolved_at is not null from public.booking_conflict
    where ical_uid = 'f2-over'$$,
  $$values ('kept'::text, true)$$,
  'the conflict is kept'
);
select is(
  (select status from public.booking where id = '00000000-0000-0000-000c-000000000009'),
  'confirmed', 'keeping does not change the booking'
);
select throws_ok(
  $$update public.booking_conflict set resolution = 'block_removed' where ical_uid = 'f2-over'$$,
  '23514', null, 'a resolution is final'
);
select throws_ok(
  $$update public.booking_conflict set end_date = '2030-09-20' where ical_uid = 'f2-over'$$,
  '23514', null, 'the detected dates never change'
);
select throws_ok(
  $$update public.booking_conflict set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where ical_uid = 'f2-over'$$,
  '42501', null, 'tenant_id is immutable'
);
select throws_ok(
  $$insert into public.booking_conflict (
      tenant_id, booking_id, ical_feed_id, ical_uid, start_date, end_date, resolved_at
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000c-000000000004',
      '00000000-0000-0000-0009-00000000000a', 'x', '2030-06-10', '2030-06-11', now())$$,
  '23514', null, 'resolved_at and resolution go together'
);

-- Isolation -------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is(
  (select count(*)::integer from public.booking_conflict), 0,
  'the owner of B sees no booking_conflict of A'
);
select ok(
  'booking_conflict' <> all (array(select tests.tables_with_rows_of_tenant(
    '00000000-0000-0000-0000-00000000000a'))),
  'tables_with_rows_of_tenant: B sees no booking_conflict row of A'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  (select count(*)::integer from public.booking_conflict), 4, 'staff of A sees A''s conflicts'
);
select throws_ok(
  $$insert into public.booking_conflict (
      tenant_id, booking_id, ical_feed_id, ical_uid, start_date, end_date
    ) values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000c-000000000004',
      '00000000-0000-0000-0009-00000000000a', 'x', '2030-06-10', '2030-06-11')$$,
  '42501', null, 'a member cannot insert a conflict'
);
select throws_ok(
  $$update public.booking_conflict set resolution = 'kept', resolved_at = now()$$,
  '42501', null, 'a member cannot update a conflict directly'
);
select throws_ok(
  $$delete from public.booking_conflict$$, '42501', null, 'a member cannot delete a conflict'
);
select throws_ok(
  $$select * from public.outbox_booking_conflict_email('00000000-0000-0000-000c-000000000009')$$,
  '42501', null, 'a member cannot read the conflict email context'
);
select throws_ok(
  $$select * from public.claim_stale_refunds(10)$$, '42501', null,
  'a member cannot call claim_stale_refunds'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select count(*)::integer from public.booking_conflict), 0,
  'the booking''s guest sees no conflict'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select count(*) from public.booking_conflict$$, '42501', null,
  'anon cannot read booking_conflict'
);
select throws_ok(
  $$select public.keep_booking_despite_conflict('00000000-0000-0000-000c-000000000009')$$,
  '42501', null, 'anon cannot execute keep_booking_despite_conflict'
);
select tests.clear_authentication();
set local role service_role;
select throws_ok(
  $$delete from public.booking_conflict$$, '42501', null, 'the service role cannot delete a conflict'
);
reset role;

select * from finish();
rollback;
