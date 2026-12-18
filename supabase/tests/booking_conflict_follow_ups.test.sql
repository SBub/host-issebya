-- M4.7 follow-ups (issue #210, D5, D7): iCal conflicts recorded when a booking is confirmed (on
-- time and late, once), the echo rule needs an export fetch between booking and block
-- (ical_export stamps property_unit.ical_export_last_fetched_at without moving updated_at;
-- ical_export(token, false), our own sync agent's fetch, does not stamp, issue #213), a
-- block_removed conflict reopens while a kept one does not, the guest's cancel email is queued at
-- cancel time, only this unit's own-export UIDs are skipped, claim_stale_refunds counts re-sends,
-- grants and tenant isolation. now() is constant in this transaction, so every order in time is
-- set explicitly.
begin;
select plan(48);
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

-- Fixture -----------------------------------------------------------------------------------------
-- Tenant A: unit A (seeded, feed A airbnb) and unit A2 (a room of the same property).
-- Feeds of unit A: fx (vrbo, item 1), fr (booking, item 3), fo (other, item 5); feed f2 of unit A2.
-- Bookings, guest X:
--   h1 live hold 2030-03-15..17, open cs_h1          h2 hold due 5 minutes ago 2030-04-15..17, cs_h2
--   e1 confirmed 2030-06-07..09, created 2 h ago     e2 confirmed 2030-06-14..16, created 30 min ago
--   r1 confirmed 2030-08-10..14                      c1 confirmed 2030-09-10..12, paid pi_c1
--   e3 confirmed on unit A2 2030-06-07..09, created 2 h ago
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values (
  '00000000-0000-0000-0002-0000000000a2', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A2', 2, 5000, 'EUR'
);
update public.property_unit set ical_export_token = 'token-unit-a2'
  where id = '00000000-0000-0000-0002-0000000000a2';

insert into public.ical_feed (id, tenant_id, property_unit_id, source, url, next_sync_at) values
  ('00000000-0000-0000-0009-0000000000f1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', 'vrbo', 'https://www.vrbo.com/fx.ics',
    '2100-01-01 00:00:00+00'),
  ('00000000-0000-0000-0009-0000000000f3', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', 'booking', 'https://admin.booking.com/fr.ics',
    '2100-01-01 00:00:00+00'),
  ('00000000-0000-0000-0009-0000000000f4', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', 'other', 'https://example.com/fo.ics',
    '2100-01-01 00:00:00+00'),
  ('00000000-0000-0000-0009-0000000000f2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-0000000000a2', 'airbnb', 'https://www.airbnb.com/f2.ics',
    '2100-01-01 00:00:00+00');

insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  hold_expires_at, nightly, total_cents, platform_fee_cents, currency, client_request_id,
  created_at
)
select v.id::uuid, '00000000-0000-0000-0000-00000000000a', v.unit::uuid,
  '00000000-0000-0000-0003-0000000000d1', v.s::date, v.e::date, 2, v.status, v.hold,
  (select jsonb_agg('{}'::jsonb) from generate_series(1, v.e::date - v.s::date)), 20000, 2000,
  'EUR', gen_random_uuid(), v.created
from (values
  ('00000000-0000-0000-000f-0000000000a1', '00000000-0000-0000-0002-00000000000a', '2030-03-15',
    '2030-03-17', 'hold', now() + interval '30 minutes', now()),
  ('00000000-0000-0000-000f-0000000000a2', '00000000-0000-0000-0002-00000000000a', '2030-04-15',
    '2030-04-17', 'hold', now() - interval '5 minutes', now()),
  ('00000000-0000-0000-000f-0000000000e1', '00000000-0000-0000-0002-00000000000a', '2030-06-07',
    '2030-06-09', 'confirmed', null, now() - interval '2 hours'),
  ('00000000-0000-0000-000f-0000000000e2', '00000000-0000-0000-0002-00000000000a', '2030-06-14',
    '2030-06-16', 'confirmed', null, now() - interval '30 minutes'),
  ('00000000-0000-0000-000f-0000000000e3', '00000000-0000-0000-0002-0000000000a2', '2030-06-07',
    '2030-06-09', 'confirmed', null, now() - interval '2 hours'),
  ('00000000-0000-0000-000f-0000000000b1', '00000000-0000-0000-0002-00000000000a', '2030-08-10',
    '2030-08-14', 'confirmed', null, now()),
  ('00000000-0000-0000-000f-0000000000c1', '00000000-0000-0000-0002-00000000000a', '2030-09-10',
    '2030-09-12', 'confirmed', null, now())
) as v (id, unit, s, e, status, hold, created);

insert into public.payment (
  id, tenant_id, booking_id, stripe_checkout_session_id, stripe_payment_intent_id,
  stripe_charge_id, amount_cents, currency, status, paid_at
) values
  ('00000000-0000-0000-000d-0000000000a1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000f-0000000000a1', 'cs_h1', null, null, 20000, 'EUR', 'open', null),
  ('00000000-0000-0000-000d-0000000000a2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000f-0000000000a2', 'cs_h2', null, null, 20000, 'EUR', 'open', null),
  ('00000000-0000-0000-000d-0000000000c1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000f-0000000000c1', 'cs_c1', 'pi_c1', 'ch_c1', 20000, 'EUR', 'paid',
    now());

-- Item 1: conflicts at confirm ----------------------------------------------------------------------
set local role service_role;
select results_eq(
  $$select status, conflicts, echoes from tests.sync_feed('00000000-0000-0000-0009-0000000000f1',
    '[{"uid":"x1","start":"2030-03-16","end":"2030-03-18"},
      {"uid":"x2","start":"2030-04-16","end":"2030-04-18"}]'::jsonb)$$,
  $$values ('applied'::text, 0, 0)$$,
  'blocks over two holds are no conflicts yet'
);
select is(
  public.confirm_booking_from_sweeper('00000000-0000-0000-000f-0000000000a1', 'cs_h1', 'pi_h1',
    null, 20000, 'EUR'),
  'confirmed', 'the live hold h1 is confirmed'
);
reset role;
select results_eq(
  $$select ical_feed_id, ical_uid, resolution from public.booking_conflict
    where booking_id = '00000000-0000-0000-000f-0000000000a1'$$,
  $$values ('00000000-0000-0000-0009-0000000000f1'::uuid, 'x1'::text, null::text)$$,
  'confirming h1 records one conflict for the block imported while it was a hold'
);
select results_eq(
  $$select e.data - 'first_seen_at' from public.booking_event e
    where e.booking_id = '00000000-0000-0000-000f-0000000000a1' and e.type = 'conflict'$$,
  $$select pg_catalog.jsonb_build_object('ical_feed_id', '00000000-0000-0000-0009-0000000000f1',
      'source', 'vrbo', 'booking_conflict_id', c.id)
    from public.booking_conflict c where c.booking_id = '00000000-0000-0000-000f-0000000000a1'$$,
  'one iCal conflict event for h1'
);
select results_eq(
  $$select dedupe_key from public.outbox
    where kind = 'host_booking_conflict'
      and payload->>'booking_id' = '00000000-0000-0000-000f-0000000000a1'$$,
  $$select 'booking-conflict-' || c.id from public.booking_conflict c
    where c.booking_id = '00000000-0000-0000-000f-0000000000a1'$$,
  'one host_booking_conflict outbox row booking-conflict-<id> for h1'
);

set local role service_role;
select results_eq(
  $$select status, conflicts from tests.sync_feed('00000000-0000-0000-0009-0000000000f1',
    '[{"uid":"x1","start":"2030-03-16","end":"2030-03-18"},
      {"uid":"x2","start":"2030-04-16","end":"2030-04-18"},
      {"uid":"x3","start":"2031-01-01","end":"2031-01-02"}]'::jsonb)$$,
  $$values ('applied'::text, 0)$$,
  'a later changed apply of the feed finds no new conflict for h1'
);
select is(
  public.confirm_booking_from_sweeper('00000000-0000-0000-000f-0000000000a2', 'cs_h2', 'pi_h2',
    null, 20000, 'EUR'),
  'confirmed', 'the late hold h2 is confirmed'
);
reset role;
select is(
  (select count(*)::integer from public.booking_conflict
    where booking_id = '00000000-0000-0000-000f-0000000000a1'),
  1, 'h1 still has one conflict'
);
select is(
  (select count(*)::integer from public.outbox
    where kind = 'host_booking_conflict'
      and payload->>'booking_id' = '00000000-0000-0000-000f-0000000000a1'),
  1, 'h1 is alerted once'
);
select is(
  (select count(*)::integer from public.booking_conflict
    where booking_id = '00000000-0000-0000-000f-0000000000a2' and ical_uid = 'x2'),
  1, 'the late hold h2 gets one conflict for x2'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000f-0000000000a2' and type = 'conflict'
      and (data ? 'late_hold' or data ? 'reason')),
  0, 'no late_hold conflict event any more'
);
select is(
  (select count(*)::integer from public.outbox
    where kind = 'host_booking_conflict'
      and payload->>'booking_id' = '00000000-0000-0000-000f-0000000000a2'),
  1, 'the late hold h2 is alerted exactly once'
);

-- Item 2: the echo rule needs an export fetch ---------------------------------------------------------
alter table public.property_unit disable trigger property_unit_set_updated_at;
update public.property_unit set updated_at = '2000-01-01 00:00:00+00'
  where id = '00000000-0000-0000-0002-00000000000a';
alter table public.property_unit enable trigger property_unit_set_updated_at;

select tests.authenticate_as_anon();
select is(
  (select unit_name from public.ical_export('token-unit-a')), 'Unit A',
  'anon fetches unit A''s export'
);
select is(
  (select count(*)::integer from public.ical_export('no-such-token')), 0,
  'an unknown token has no row'
);
select tests.clear_authentication();
select results_eq(
  $$select ical_export_last_fetched_at, updated_at from public.property_unit
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  $$values (now(), '2000-01-01 00:00:00+00'::timestamptz)$$,
  'the export fetch is stamped and updated_at does not move'
);
select is(
  (select ical_export_last_fetched_at from public.property_unit
    where id = '00000000-0000-0000-0002-00000000000b'),
  null, 'another unit is not stamped'
);
select tests.authenticate_as_anon();
select is(
  (select unit_name from public.ical_export('token-unit-a2', false)), 'Unit A2',
  'our own sync agent''s fetch is still served'
);
select tests.clear_authentication();
select is(
  (select ical_export_last_fetched_at from public.property_unit
    where id = '00000000-0000-0000-0002-0000000000a2'),
  null, 'our own sync''s fetch is not stamped'
);
update public.property_unit set name = 'Unit A renamed'
  where id = '00000000-0000-0000-0002-00000000000a';
select is(
  (select updated_at from public.property_unit where id = '00000000-0000-0000-0002-00000000000a'),
  now(), 'an ordinary unit update still moves updated_at'
);

-- The fetch an hour ago: after e1 was created (2 hours ago), before e2 (30 minutes ago).
update public.property_unit set ical_export_last_fetched_at = now() - interval '1 hour'
  where id = '00000000-0000-0000-0002-00000000000a';
set local role service_role;
select results_eq(
  $$select status, conflicts, echoes from tests.sync_feed('00000000-0000-0000-0009-00000000000a',
    '[{"uid":"echo-e1","start":"2030-06-07","end":"2030-06-09"},
      {"uid":"real-e2","start":"2030-06-14","end":"2030-06-16"}]'::jsonb)$$,
  $$values ('applied'::text, 1, 1)$$,
  'exact dates fetched after the booking are an echo; fetched before the booking, a conflict'
);
select results_eq(
  $$select status, conflicts, echoes from tests.sync_feed('00000000-0000-0000-0009-0000000000f2',
    '[{"uid":"real-e3","start":"2030-06-07","end":"2030-06-09"}]'::jsonb)$$,
  $$values ('applied'::text, 1, 0)$$,
  'exact dates on a unit whose export was only fetched by our own sync are a conflict'
);
reset role;
select is(
  (select export_fetched_at from public.blocked_date where ical_uid = 'real-e3'), null,
  'a block seen after only our own sync''s fetch has no export evidence'
);
select results_eq(
  $$select ical_uid, export_fetched_at from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-00000000000a' order by ical_uid$$,
  $$values ('echo-e1'::text, now() - interval '1 hour'), ('real-e2', now() - interval '1 hour')$$,
  'new blocks store the unit''s export stamp'
);
select results_eq(
  $$select booking_id, ical_uid from public.booking_conflict
    where ical_uid in ('echo-e1', 'real-e2', 'real-e3') order by ical_uid$$,
  $$values ('00000000-0000-0000-000f-0000000000e2'::uuid, 'real-e2'::text),
    ('00000000-0000-0000-000f-0000000000e3'::uuid, 'real-e3')$$,
  'only the blocks without export evidence open conflicts'
);

-- A later fetch does not change the evidence of a block already stored.
update public.property_unit set ical_export_last_fetched_at = now()
  where id = '00000000-0000-0000-0002-00000000000a';
set local role service_role;
select results_eq(
  $$select status, conflicts, echoes from tests.sync_feed('00000000-0000-0000-0009-00000000000a',
    '[{"uid":"echo-e1","start":"2030-06-07","end":"2030-06-09"},
      {"uid":"real-e2","start":"2030-06-14","end":"2030-06-16"}]'::jsonb)$$,
  $$values ('applied'::text, 0, 1)$$,
  'a re-apply after a later fetch keeps the same echo and opens nothing new'
);
reset role;

-- Item 3: a block_removed conflict reopens, a kept one does not ---------------------------------
set local role service_role;
select results_eq(
  $$select conflicts from tests.sync_feed('00000000-0000-0000-0009-0000000000f3',
    '[{"uid":"r-over","start":"2030-08-12","end":"2030-08-16"}]'::jsonb)$$,
  $$values (1)$$,
  'r-over opens a conflict over r1'
);
select results_eq(
  $$select conflicts from tests.sync_feed('00000000-0000-0000-0009-0000000000f3',
    '[{"uid":"r-other","start":"2031-02-01","end":"2031-02-02"}]'::jsonb)$$,
  $$values (0)$$,
  'r-over is gone'
);
select results_eq(
  $$select conflicts from tests.sync_feed('00000000-0000-0000-0009-0000000000f3',
    '[{"uid":"r-over","start":"2030-08-12","end":"2030-08-16"},
      {"uid":"r-other","start":"2031-02-01","end":"2031-02-02"}]'::jsonb)$$,
  $$values (1)$$,
  'r-over is back and opens a new conflict'
);
reset role;
select results_eq(
  $$select resolution from public.booking_conflict where ical_uid = 'r-over'
    order by resolution nulls last$$,
  $$values ('block_removed'::text), (null::text)$$,
  'one block_removed and one open conflict for r-over'
);
select is(
  (select count(*)::integer from public.outbox
    where kind = 'host_booking_conflict'
      and payload->>'booking_id' = '00000000-0000-0000-000f-0000000000b1'),
  2, 'the returning block alerts again'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  public.keep_booking_despite_conflict(
    (select id from public.booking_conflict where ical_uid = 'r-over' and resolution is null)),
  true, 'staff of A keeps r1 despite r-over'
);
select tests.clear_authentication();
set local role service_role;
select results_eq(
  $$select conflicts from tests.sync_feed('00000000-0000-0000-0009-0000000000f3',
    '[{"uid":"r-over","start":"2030-08-12","end":"2030-08-16"}]'::jsonb)$$,
  $$values (0)$$,
  'a kept conflict with its block still there opens nothing'
);
reset role;
select is(
  (select count(*)::integer from public.booking_conflict where ical_uid = 'r-over'), 2,
  'still two conflicts for r-over'
);
select ok(
  (select i.indisunique and i.indpred is not null from pg_index i
    where i.indexrelid = 'public.booking_conflict_open_or_kept_key'::regclass),
  'booking_conflict_open_or_kept_key is a partial unique index'
);

-- Item 4: the cancel email at cancel time --------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select lives_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000f-0000000000c1', null)$$,
  'staff of A cancels c1'
);
select tests.clear_authentication();
select results_eq(
  $$select kind, dedupe_key from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000f-0000000000c1' and kind like 'guest_%'$$,
  $$values ('guest_booking_cancelled'::text,
    'booking-cancelled-00000000-0000-0000-000f-0000000000c1'::text)$$,
  'the cancel queues guest_booking_cancelled in the cancel transaction'
);
select is(
  (select data->>'reason' from public.booking_event
    where booking_id = '00000000-0000-0000-000f-0000000000c1' and type = 'refund_requested'),
  'host_cancelled', 'the refund_requested event carries reason host_cancelled'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select lives_ok(
  $$select * from public.cancel_booking_by_host('00000000-0000-0000-000f-0000000000c1', null)$$,
  'a repeated cancel'
);
select tests.clear_authentication();
select is(
  (select count(*)::integer from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000f-0000000000c1' and kind like 'guest_%'),
  1, 'a repeated cancel queues nothing new'
);

-- Item 6b: stale refund re-sends ------------------------------------------------------------------------
alter table public.payment disable trigger payment_set_updated_at;
update public.payment set updated_at = now() - interval '11 minutes'
  where id = '00000000-0000-0000-000d-0000000000c1';
alter table public.payment enable trigger payment_set_updated_at;
set local role service_role;
select results_eq(
  $$select booking_id, resends from public.claim_stale_refunds(200)$$,
  $$values ('00000000-0000-0000-000f-0000000000c1'::uuid, 1)$$,
  'a stale refund is claimed with resends 1'
);
select is_empty(
  $$select * from public.claim_stale_refunds(200)$$,
  'a second claim right after finds nothing: the claim moved updated_at'
);
reset role;
alter table public.payment disable trigger payment_set_updated_at;
update public.payment set updated_at = now() - interval '11 minutes'
  where id = '00000000-0000-0000-000d-0000000000c1';
alter table public.payment enable trigger payment_set_updated_at;
set local role service_role;
select results_eq(
  $$select booking_id, resends from public.claim_stale_refunds(200)$$,
  $$values ('00000000-0000-0000-000f-0000000000c1'::uuid, 2)$$,
  'ten minutes later it is claimed again with resends 2'
);

-- Item 4, continued: the refund email -----------------------------------------------------------------
select is(
  public.record_booking_refund('00000000-0000-0000-000d-0000000000c1', 're_c1'), 'refunded',
  'c1''s refund is recorded'
);
reset role;
select results_eq(
  $$select kind, dedupe_key from public.outbox
    where payload->>'booking_id' = '00000000-0000-0000-000f-0000000000c1' and kind like 'guest_%'
    order by kind$$,
  $$values ('guest_booking_cancelled'::text,
      'booking-cancelled-00000000-0000-0000-000f-0000000000c1'::text),
    ('guest_booking_refunded', 'booking-refunded-00000000-0000-0000-000f-0000000000c1')$$,
  'the refund queues guest_booking_refunded and no second cancel email'
);

-- Item 5: own UIDs per unit ----------------------------------------------------------------------------
set local role service_role;
select results_eq(
  $$select status, upserted from tests.sync_feed('00000000-0000-0000-0009-0000000000f4',
    '[{"uid":"booking-00000000-0000-0000-000f-0000000000e1@host-issebya",
        "start":"2032-01-01","end":"2032-01-03"},
      {"uid":"booking-00000000-0000-0000-000f-0000000000e3@host-issebya",
        "start":"2032-02-01","end":"2032-02-03"},
      {"uid":"x@host-issebya","start":"2032-03-01","end":"2032-03-03"}]'::jsonb)$$,
  $$values ('applied'::text, 2)$$,
  'only the unit''s own export UID is skipped'
);
reset role;
select results_eq(
  $$select ical_uid from public.blocked_date
    where ical_feed_id = '00000000-0000-0000-0009-0000000000f4' order by ical_uid$$,
  $$values ('booking-00000000-0000-0000-000f-0000000000e3@host-issebya'::text),
    ('x@host-issebya')$$,
  'a sibling unit''s export UID and a malformed one are stored'
);

-- Isolation and grants ---------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is(
  (select count(*)::integer from public.booking_conflict), 0,
  'the owner of B sees no booking_conflict of A'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select private.open_booking_conflicts(null, null)$$, '42501', null,
  'anon cannot execute open_booking_conflicts'
);
select tests.clear_authentication();

select * from finish();
rollback;
