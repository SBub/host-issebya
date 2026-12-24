-- The host's payout after check-out (issue #165, D2, D4, D5, D6): the transfer columns and
-- constraints on booking (UNIQUE booking_stripe_transfer_id_key), the forward-only transfer moves,
-- claim_due_transfers (who is due, the property's local today, the 1 hour re-claim, only_tenant,
-- batch_size), record_transfer, release_transfer_claim (one host_payout_blocked email per tenant
-- and UTC day), skip_transfer, note_transfer_error, outbox_payout_blocked_email, grants and
-- tenant isolation.
begin;
select plan(76);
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

create function tests.kiritimati_today()
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'Pacific/Kiritimati')::date;
$$;

-- What the service role's first claim returned. The tests schema grants usage to anon and
-- authenticated only; this transaction is rolled back.
grant usage on schema tests to service_role;
create table tests.claimed (
  booking_id uuid,
  tenant_id uuid,
  amount_cents bigint,
  currency text,
  stripe_account_id text,
  stripe_charge_id text,
  stripe_payment_intent_id text,
  transfers_active boolean
);
grant all on table tests.claimed to service_role;

-- Structure ---------------------------------------------------------------------------------------
select has_column('public', 'booking', 'transfer_status', 'booking has transfer_status');
select col_default_is(
  'public', 'booking', 'transfer_status', 'none', 'transfer_status defaults to none'
);
select col_not_null('public', 'booking', 'transfer_status', 'transfer_status is not null');
select col_type_is('public', 'booking', 'stripe_transfer_id', 'text', 'stripe_transfer_id is text');
select col_type_is(
  'public', 'booking', 'transfer_amount_cents', 'bigint', 'transfer_amount_cents is bigint'
);
select col_type_is(
  'public', 'booking', 'transfer_claimed_at', 'timestamp with time zone',
  'transfer_claimed_at is timestamptz'
);
select col_type_is(
  'public', 'booking', 'transferred_at', 'timestamp with time zone', 'transferred_at is timestamptz'
);
select col_type_is(
  'public', 'booking', 'transfer_last_error', 'text', 'transfer_last_error is text'
);
select is(
  (select contype::text from pg_constraint
    where conname = 'booking_stripe_transfer_id_key' and conrelid = 'public.booking'::regclass),
  'u', 'booking_stripe_transfer_id_key is a UNIQUE constraint on booking'
);
select is(
  (select count(*)::integer from pg_constraint
    where conrelid = 'public.booking'::regclass and contype = 'c' and conname in (
      'booking_transfer_status_check', 'booking_transfer_amount_check',
      'booking_transfer_id_check', 'booking_transferred_check', 'booking_transfer_pending_check'
    )),
  5, 'the five transfer check constraints exist'
);
select has_index('public', 'booking', 'booking_transfer_due_idx', 'booking_transfer_due_idx exists');

-- Fixture -----------------------------------------------------------------------------------------
-- Tenant A (account ready) on unit A (Lisbon): t1 confirmed, paid, checks out today (total 20000,
-- fee 2000); t2 hold; t3 expired + paid; t4 cancelled + paid; t5 confirmed + refund_pending; t6
-- confirmed + refunded; t7 confirmed without a payment (the seed shape); t8 confirmed + paid,
-- checks out tomorrow; t9 confirmed + paid with the fee equal to the total (nothing to pay out);
-- t10 confirmed + paid, long past. Unit K (Pacific/Kiritimati, UTC+14) holds tk and unit P
-- (Pacific/Pago_Pago, UTC-11) holds tp, both checking out on Kiritimati's today. Tenant B (no
-- account) holds tB, confirmed, paid, checks out today.
update public.tenant
  set stripe_account_id = 'acct_test_a', stripe_account_transfers_active = true
  where id = '00000000-0000-0000-0000-00000000000a';


insert into public.property (id, tenant_id, name, timezone) values
  ('00000000-0000-0000-0001-0000000001a1', '00000000-0000-0000-0000-00000000000a',
    'Property K', 'Pacific/Kiritimati'),
  ('00000000-0000-0000-0001-0000000001a2', '00000000-0000-0000-0000-00000000000a',
    'Property P', 'Pacific/Pago_Pago');
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency
) values
  ('00000000-0000-0000-0002-0000000001a1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-0000000001a1', 'apartment', 'Unit K', 2, 10000, 'EUR'),
  ('00000000-0000-0000-0002-0000000001a2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0001-0000000001a2', 'apartment', 'Unit P', 2, 10000, 'EUR');

insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  hold_expires_at, nightly, total_cents, platform_fee_cents, currency, client_request_id
) values
  ('00000000-0000-0000-000b-000000000101', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(-3), tests.local_day(0), 2, 'confirmed', null,
    '[{}, {}, {}]', 20000, 2000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-000000000102', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(5), tests.local_day(7), 2, 'hold', now() + interval '30 minutes',
    '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-000000000103', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(-10), tests.local_day(-8), 2, 'expired', null,
    '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-000000000104', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(-12), tests.local_day(-11), 2, 'cancelled', null,
    '[{}]', 20000, 2000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-000000000105', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(-20), tests.local_day(-18), 2, 'confirmed', null,
    '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-000000000106', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(-23), tests.local_day(-21), 2, 'confirmed', null,
    '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-000000000107', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(-26), tests.local_day(-24), 2, 'confirmed', null,
    '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-000000000108', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(0), tests.local_day(1), 2, 'confirmed', null,
    '[{}]', 20000, 2000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-000000000109', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(-30), tests.local_day(-28), 2, 'confirmed', null,
    '[{}, {}]', 20000, 20000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-000000000110', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
    tests.local_day(-40), tests.local_day(-38), 2, 'confirmed', null,
    '[{}, {}]', 30000, 3000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-0000000001a1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-0000000001a1', '00000000-0000-0000-0003-0000000000d1',
    tests.kiritimati_today() - 2, tests.kiritimati_today(), 2, 'confirmed', null,
    '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-0000000001a2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-0002-0000000001a2', '00000000-0000-0000-0003-0000000000d1',
    tests.kiritimati_today() - 2, tests.kiritimati_today(), 2, 'confirmed', null,
    '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid()),
  ('00000000-0000-0000-000b-0000000001b1', '00000000-0000-0000-0000-00000000000b',
    '00000000-0000-0000-0002-00000000000b', '00000000-0000-0000-0003-0000000000d2',
    tests.local_day(-2), tests.local_day(0), 2, 'confirmed', null,
    '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid());

insert into public.payment (
  tenant_id, booking_id, stripe_checkout_session_id, stripe_payment_intent_id, stripe_charge_id,
  amount_cents, currency, status, paid_at
)
select k.tenant_id, k.id, 'cs_tr_' || right(k.id::text, 3), 'pi_tr_' || right(k.id::text, 3),
  'ch_tr_' || right(k.id::text, 3), k.total_cents, k.currency, v.status, now()
from public.booking k
join (values
  ('00000000-0000-0000-000b-000000000101'::uuid, 'paid'),
  ('00000000-0000-0000-000b-000000000102', 'open'),
  ('00000000-0000-0000-000b-000000000103', 'paid'),
  ('00000000-0000-0000-000b-000000000104', 'paid'),
  ('00000000-0000-0000-000b-000000000105', 'refund_pending'),
  ('00000000-0000-0000-000b-000000000106', 'refunded'),
  ('00000000-0000-0000-000b-000000000108', 'paid'),
  ('00000000-0000-0000-000b-000000000109', 'paid'),
  ('00000000-0000-0000-000b-000000000110', 'paid'),
  ('00000000-0000-0000-000b-0000000001a1', 'paid'),
  ('00000000-0000-0000-000b-0000000001a2', 'paid'),
  ('00000000-0000-0000-000b-0000000001b1', 'paid')
) as v (id, status) on v.id = k.id;

-- claim_due_transfers -----------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select lives_ok(
  $$insert into tests.claimed
    select * from public.claim_due_transfers(50, '00000000-0000-0000-0000-00000000000a')$$,
  'the service role claims tenant A''s due transfers'
);
select results_eq(
  $$select booking_id from tests.claimed
    where booking_id <> '00000000-0000-0000-000b-0000000001a2' order by booking_id$$,
  $$values ('00000000-0000-0000-000b-000000000101'::uuid),
    ('00000000-0000-0000-000b-000000000109'::uuid),
    ('00000000-0000-0000-000b-000000000110'::uuid),
    ('00000000-0000-0000-000b-0000000001a1'::uuid)$$,
  'only confirmed, paid bookings whose check-out day has come locally are claimed (not a hold, an expired, a cancelled, a refunded, an unpaid or a tomorrow booking)'
);
select is(
  exists (select 1 from tests.claimed where booking_id = '00000000-0000-0000-000b-0000000001a2'),
  tests.kiritimati_today() <= (now() at time zone 'Pacific/Pago_Pago')::date,
  'a Pago Pago booking is claimed only once its check-out day has come in Pago Pago'
);
select results_eq(
  $$select tenant_id, amount_cents, currency, stripe_account_id, stripe_charge_id,
      stripe_payment_intent_id, transfers_active
    from tests.claimed where booking_id = '00000000-0000-0000-000b-000000000101'$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, 18000::bigint, 'EUR'::text,
    'acct_test_a'::text, 'ch_tr_101'::text, 'pi_tr_101'::text, true)$$,
  'the claim returns the amount (total minus fee), the account, the charge and the intent'
);
select is_empty(
  $$select * from public.claim_due_transfers(50, '00000000-0000-0000-0000-00000000000a')$$,
  'a second claim right after returns nothing'
);
select results_eq(
  $$select booking_id, stripe_account_id, transfers_active
    from public.claim_due_transfers(50, '00000000-0000-0000-0000-00000000000b')$$,
  $$values ('00000000-0000-0000-000b-0000000001b1'::uuid, null::text, false)$$,
  'only_tenant limits the claim to tenant B, whose account is not ready'
);
select throws_ok(
  $$select * from public.claim_due_transfers(0)$$,
  '22023', null, 'batch_size 0 raises 22023'
);
select throws_ok(
  $$select * from public.claim_due_transfers(null)$$,
  '22023', null, 'a null batch_size raises 22023'
);
reset role;

select results_eq(
  $$select transfer_status, transfer_amount_cents, transfer_claimed_at is not null
    from public.booking where id = '00000000-0000-0000-000b-000000000101'$$,
  $$values ('pending'::text, 18000::bigint, true)$$,
  'the claimed booking is pending with its amount and claim time'
);
select is(
  (select count(*)::integer from public.booking
    where transfer_status <> 'none' and id in (
      '00000000-0000-0000-000b-000000000102', '00000000-0000-0000-000b-000000000103',
      '00000000-0000-0000-000b-000000000104', '00000000-0000-0000-000b-000000000105',
      '00000000-0000-0000-000b-000000000106', '00000000-0000-0000-000b-000000000107',
      '00000000-0000-0000-000b-000000000108'
    )),
  0, 'the bookings not due keep transfer_status none'
);

-- Re-claim after 1 hour ---------------------------------------------------------------------------
update public.booking set transfer_claimed_at = now() - interval '59 minutes'
  where id = '00000000-0000-0000-000b-000000000101';
select set_config('role', 'service_role', true);
select is_empty(
  $$select * from public.claim_due_transfers(50, '00000000-0000-0000-0000-00000000000a')$$,
  'a pending claim 59 minutes old is not claimed again'
);
reset role;
update public.booking set transfer_claimed_at = now() - interval '61 minutes'
  where id in ('00000000-0000-0000-000b-000000000101', '00000000-0000-0000-000b-0000000001a1');
select set_config('role', 'service_role', true);
select is(
  (select count(*)::integer
    from public.claim_due_transfers(1, '00000000-0000-0000-0000-00000000000a')),
  1, 'a pending claim 61 minutes old is claimed again, batch_size honoured'
);
select is(
  (select count(*)::integer
    from public.claim_due_transfers(50, '00000000-0000-0000-0000-00000000000a')),
  1, 'the other stale claim comes with the next call'
);
reset role;
select results_eq(
  $$select transfer_status, transfer_amount_cents, transfer_claimed_at > now() - interval '1 minute'
    from public.booking where id = '00000000-0000-0000-000b-000000000101'$$,
  $$values ('pending'::text, 18000::bigint, true)$$,
  'the re-claim keeps the amount and renews the claim time'
);

-- record_transfer ---------------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.record_transfer('00000000-0000-0000-000b-000000000101', 'tr_t101'),
  'recorded', 'record_transfer records a pending booking'
);
select is(
  public.record_transfer('00000000-0000-0000-000b-000000000101', 'tr_t101'),
  'already_recorded', 'the same transfer again is already_recorded'
);
select throws_ok(
  $$select public.record_transfer('00000000-0000-0000-000b-000000000101', 'tr_other')$$,
  'P0001', 'booking already transferred with another transfer',
  'another transfer id on a transferred booking raises P0001'
);
select throws_ok(
  $$select public.record_transfer('00000000-0000-0000-000b-0000000001a1', 'tr_t101')$$,
  '23505', 'duplicate key value violates unique constraint "booking_stripe_transfer_id_key"',
  'one transfer never pays two bookings (booking_stripe_transfer_id_key)'
);
select throws_ok(
  $$select public.record_transfer('00000000-0000-0000-000b-000000000108', 'tr_t108')$$,
  'P0001', 'booking transfer not claimed', 'a booking that is not claimed raises P0001'
);
select throws_ok(
  $$select public.record_transfer('00000000-0000-0000-000b-0000000001a1', 'po_123')$$,
  '22023', null, 'a non-transfer id raises 22023'
);
select throws_ok(
  $$select public.record_transfer('00000000-0000-0000-000b-0000000009ff', 'tr_x')$$,
  'P0002', null, 'an unknown booking raises P0002'
);
reset role;

select results_eq(
  $$select transfer_status, stripe_transfer_id, transferred_at is not null, transfer_last_error
    from public.booking where id = '00000000-0000-0000-000b-000000000101'$$,
  $$values ('transferred'::text, 'tr_t101'::text, true, null::text)$$,
  'the booking is transferred with the transfer id and time'
);
select results_eq(
  $$select type, data from public.booking_event
    where booking_id = '00000000-0000-0000-000b-000000000101'$$,
  $$values ('transferred'::text, '{"amount_cents": 18000, "transfer_id": "tr_t101"}'::jsonb)$$,
  'exactly one transferred event with the amount and the transfer id'
);

-- Transfer moves ----------------------------------------------------------------------------------
select throws_ok(
  $$update public.booking set transfer_status = 'none', stripe_transfer_id = null
    where id = '00000000-0000-0000-000b-000000000101'$$,
  '23514', null, 'transferred never moves back to none'
);
select throws_ok(
  $$update public.booking set transfer_status = 'transferred', stripe_transfer_id = 'tr_t108',
      transferred_at = now(), transfer_amount_cents = 18000
    where id = '00000000-0000-0000-000b-000000000108'$$,
  '23514', null, 'none never moves straight to transferred'
);
select throws_ok(
  $$update public.booking set transfer_status = 'none'
    where id = '00000000-0000-0000-000b-0000000001a1'$$,
  '23514', null, 'pending moves back to none only with transfer_last_error'
);
select throws_ok(
  $$update public.booking set transfer_amount_cents = 1
    where id = '00000000-0000-0000-000b-0000000001a1'$$,
  '23514', null, 'a claimed amount never changes'
);
select throws_ok(
  $$update public.booking set stripe_transfer_id = 'tr_new'
    where id = '00000000-0000-0000-000b-000000000101'$$,
  '23514', null, 'a recorded transfer id never changes'
);

-- skip_transfer -----------------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.skip_transfer('00000000-0000-0000-000b-000000000109', 'Nothing to pay out.'),
  true, 'a zero amount is skipped'
);
select is(
  public.skip_transfer('00000000-0000-0000-000b-000000000109', 'Nothing to pay out.'),
  false, 'skipping again changes nothing'
);
select throws_ok(
  $$select public.skip_transfer('00000000-0000-0000-000b-0000000001a1', 'no')$$,
  '23514', 'a positive transfer is never skipped', 'a positive amount is never skipped'
);
select throws_ok(
  $$select public.skip_transfer('00000000-0000-0000-000b-000000000101', 'no')$$,
  'P0001', null, 'a transferred booking is never skipped'
);
reset role;
select results_eq(
  $$select transfer_status, transfer_amount_cents, transfer_last_error
    from public.booking where id = '00000000-0000-0000-000b-000000000109'$$,
  $$values ('skipped'::text, 0::bigint, 'Nothing to pay out.'::text)$$,
  'the skipped booking has amount 0 and the reason'
);
select throws_ok(
  $$update public.booking set transfer_status = 'pending', transfer_claimed_at = now()
    where id = '00000000-0000-0000-000b-000000000109'$$,
  '23514', null, 'skipped never moves back to pending'
);

-- note_transfer_error -----------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.note_transfer_error('00000000-0000-0000-000b-0000000001a1', 'Stripe error (rate_limit)'),
  'noted', 'an error is noted on a pending booking'
);
select is(
  public.note_transfer_error('00000000-0000-0000-000b-000000000108', 'Stripe error'),
  'not_pending', 'nothing is noted on a booking that is not pending'
);
reset role;
select results_eq(
  $$select transfer_status, transfer_last_error
    from public.booking where id = '00000000-0000-0000-000b-0000000001a1'$$,
  $$values ('pending'::text, 'Stripe error (rate_limit)'::text)$$,
  'the noted booking stays pending with the error'
);

-- release_transfer_claim --------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.release_transfer_claim(
    '00000000-0000-0000-000b-0000000001a1', 'The host has not finished Stripe setup.'
  ),
  true, 'a pending claim is released'
);
select is(
  public.release_transfer_claim(
    '00000000-0000-0000-000b-000000000110', 'The host has not finished Stripe setup.'
  ),
  true, 'a second claim of the same tenant is released'
);
select is(
  public.release_transfer_claim(
    '00000000-0000-0000-000b-0000000001a1', 'The host has not finished Stripe setup.'
  ),
  false, 'a booking that is not pending is not released'
);
select throws_ok(
  $$select public.release_transfer_claim('00000000-0000-0000-000b-000000000101', '  ')$$,
  '22004', null, 'a blank error raises 22004'
);
reset role;
select results_eq(
  $$select transfer_status, transfer_last_error, transfer_claimed_at
    from public.booking where id = '00000000-0000-0000-000b-0000000001a1'$$,
  $$values ('none'::text, 'The host has not finished Stripe setup.'::text, null::timestamptz)$$,
  'the released booking is none with the error and no claim time'
);
select results_eq(
  $$select kind, payload, dedupe_key from public.outbox
    where tenant_id = '00000000-0000-0000-0000-00000000000a' and kind = 'host_payout_blocked'$$,
  $$values ('host_payout_blocked'::text,
    '{"tenant_id": "00000000-0000-0000-0000-00000000000a"}'::jsonb,
    'payout-blocked-00000000-0000-0000-0000-00000000000a-'
      || to_char(now() at time zone 'UTC', 'YYYY-MM-DD'))$$,
  'two releases of one tenant on one UTC day queue exactly one host_payout_blocked email'
);

-- outbox_payout_blocked_email ---------------------------------------------------------------------
select set_config('role', 'service_role', true);
select results_eq(
  $$select recipients, tenant_name, account_ready, waiting_count
    from public.outbox_payout_blocked_email('00000000-0000-0000-0000-00000000000a')$$,
  $$values (array['owner-a@test.local']::text[], 'Tenant A'::text, true, 2)$$,
  'the email goes to the owners only, with the account state and the waiting bookings'
);
select results_eq(
  $$select recipients, tenant_name, account_ready, waiting_count
    from public.outbox_payout_blocked_email('00000000-0000-0000-0000-00000000000b')$$,
  $$values (array['owner-b@test.local']::text[], 'Tenant B'::text, false, 0)$$,
  'tenant B''s account is not ready'
);
select is_empty(
  $$select * from public.outbox_payout_blocked_email('00000000-0000-0000-0000-0000000009ff')$$,
  'no row for an unknown tenant'
);

-- A released booking is claimed again by the next run.
select results_eq(
  $$select booking_id from public.claim_due_transfers(50, '00000000-0000-0000-0000-00000000000a')
    where booking_id <> '00000000-0000-0000-000b-0000000001a2' order by booking_id$$,
  $$values ('00000000-0000-0000-000b-000000000110'::uuid),
    ('00000000-0000-0000-000b-0000000001a1'::uuid)$$,
  'released bookings are claimed again by the next run'
);
reset role;

-- Grants ------------------------------------------------------------------------------------------
select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.claim_due_transfers(50)$$, '42501', null,
  'anon cannot call claim_due_transfers'
);
select throws_ok(
  $$select public.record_transfer('00000000-0000-0000-000b-000000000108', 'tr_x')$$, '42501', null,
  'anon cannot call record_transfer'
);
select throws_ok(
  $$select public.release_transfer_claim('00000000-0000-0000-000b-000000000108', 'x')$$, '42501',
  null, 'anon cannot call release_transfer_claim'
);
select throws_ok(
  $$select public.skip_transfer('00000000-0000-0000-000b-000000000108', 'x')$$, '42501', null,
  'anon cannot call skip_transfer'
);
select throws_ok(
  $$select public.note_transfer_error('00000000-0000-0000-000b-000000000108', 'x')$$, '42501', null,
  'anon cannot call note_transfer_error'
);
select throws_ok(
  $$select * from public.outbox_payout_blocked_email('00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'anon cannot call outbox_payout_blocked_email'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.claim_due_transfers(50)$$, '42501', null,
  'a member cannot call claim_due_transfers'
);
select throws_ok(
  $$select public.record_transfer('00000000-0000-0000-000b-000000000108', 'tr_x')$$, '42501', null,
  'a member cannot call record_transfer'
);
select throws_ok(
  $$select public.release_transfer_claim('00000000-0000-0000-000b-000000000108', 'x')$$, '42501',
  null, 'a member cannot call release_transfer_claim'
);
select throws_ok(
  $$select public.skip_transfer('00000000-0000-0000-000b-000000000108', 'x')$$, '42501', null,
  'a member cannot call skip_transfer'
);
select throws_ok(
  $$select public.note_transfer_error('00000000-0000-0000-000b-000000000108', 'x')$$, '42501', null,
  'a member cannot call note_transfer_error'
);
select throws_ok(
  $$select * from public.outbox_payout_blocked_email('00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'a member cannot call outbox_payout_blocked_email'
);
select throws_ok(
  $$update public.booking set transfer_status = 'skipped'
    where id = '00000000-0000-0000-000b-000000000108'$$,
  '42501', null, 'a member cannot update transfer_status'
);
select throws_ok(
  $$update public.booking set stripe_transfer_id = 'tr_member'
    where id = '00000000-0000-0000-000b-000000000108'$$,
  '42501', null, 'a member cannot update stripe_transfer_id'
);
select results_eq(
  $$select transfer_status, stripe_transfer_id, transfer_amount_cents
    from public.booking where id = '00000000-0000-0000-000b-000000000101'$$,
  $$values ('transferred'::text, 'tr_t101'::text, 18000::bigint)$$,
  'a member of tenant A reads the transfer columns of A''s booking'
);
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000b-000000000101' and type = 'transferred'),
  1, 'a member of tenant A reads A''s transferred event'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$select transfer_status from public.booking
    where id = '00000000-0000-0000-000b-000000000101'$$,
  'a member of tenant B reads none of A''s bookings'
);
select is_empty(
  $$select * from public.booking_event
    where booking_id = '00000000-0000-0000-000b-000000000101' and type = 'transferred'$$,
  'a member of tenant B reads none of A''s transferred events'
);
select tests.clear_authentication();

select * from finish();
rollback;
