-- M4 follow-ups on the host's payout (issue #200, D2, D4, D5): transfer_failures and the final
-- failed status (note_transfer_error noted, noted, failed; one transfer_failed event; never
-- claimed again; no way out), skip_transfer for a charge refunded outside the app or disputed
-- (one transfer_skipped event, amount kept), and grants.
begin;
select plan(28);
select tests.seed_two_tenants();

create function tests.local_day(p_offset integer)
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'Europe/Lisbon')::date + p_offset;
$$;

-- Structure ---------------------------------------------------------------------------------------
select col_not_null('public', 'booking', 'transfer_failures', 'transfer_failures is not null');
select col_default_is('public', 'booking', 'transfer_failures', '0', 'transfer_failures defaults to 0');

-- Fixture -----------------------------------------------------------------------------------------
-- Tenant A, unit A, all confirmed and paid with total 20000, fee 2000: f1 (refunded outside the
-- app), f2 (disputed), f3 (fails 3 times) and f4 (other reason) checked out in the past; f5 checks
-- out in 3 weeks (never claimed, transfer_status none).
update public.tenant
  set stripe_account_id = 'acct_test_a', stripe_account_transfers_active = true
  where id = '00000000-0000-0000-0000-00000000000a';

insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  nightly, total_cents, platform_fee_cents, currency, client_request_id
)
select ('00000000-0000-0000-000c-00000000000' || n)::uuid, '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
  tests.local_day(case when n = 5 then 20 else -10 * n - 2 end),
  tests.local_day(case when n = 5 then 22 else -10 * n end), 2, 'confirmed',
  '[{}, {}]', 20000, 2000, 'EUR', gen_random_uuid()
from generate_series(1, 5) as n;

insert into public.payment (
  tenant_id, booking_id, stripe_checkout_session_id, stripe_payment_intent_id, stripe_charge_id,
  amount_cents, currency, status, paid_at
)
select k.tenant_id, k.id, 'cs_fu_' || right(k.id::text, 1), 'pi_fu_' || right(k.id::text, 1),
  'ch_fu_' || right(k.id::text, 1), k.total_cents, k.currency, 'paid', now()
from public.booking k
where k.id::text like '00000000-0000-0000-000c-%';

select set_config('role', 'service_role', true);
select is(
  (select count(*)::integer from public.claim_due_transfers(50, '00000000-0000-0000-0000-00000000000a')
    where booking_id::text like '00000000-0000-0000-000c-%'),
  4, 'f1 to f4 are claimed, f5 is not due'
);
reset role;

-- skip_transfer -----------------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.skip_transfer('00000000-0000-0000-000c-000000000001', 'refunded_outside_app'),
  true, 'a positive amount refunded outside the app is skipped'
);
select is(
  public.skip_transfer('00000000-0000-0000-000c-000000000002', 'disputed'),
  true, 'a positive amount whose charge is disputed is skipped'
);
select is(
  public.skip_transfer('00000000-0000-0000-000c-000000000005', 'refunded_outside_app'),
  true, 'a booking never claimed is skipped too'
);
select throws_ok(
  $$select public.skip_transfer('00000000-0000-0000-000c-000000000004', 'Nothing to pay out.')$$,
  '23514', 'a positive transfer is never skipped', 'any other reason on a positive amount raises 23514'
);
select is(
  public.skip_transfer('00000000-0000-0000-000c-000000000001', 'refunded_outside_app'),
  false, 'skipping again changes nothing'
);
reset role;
select results_eq(
  $$select id, transfer_status, transfer_amount_cents, transfer_last_error from public.booking
    where id in ('00000000-0000-0000-000c-000000000001', '00000000-0000-0000-000c-000000000002',
      '00000000-0000-0000-000c-000000000005')
    order by id$$,
  $$values
    ('00000000-0000-0000-000c-000000000001'::uuid, 'skipped'::text, 18000::bigint,
      'refunded_outside_app'::text),
    ('00000000-0000-0000-000c-000000000002'::uuid, 'skipped'::text, 18000::bigint, 'disputed'::text),
    ('00000000-0000-0000-000c-000000000005'::uuid, 'skipped'::text, null::bigint,
      'refunded_outside_app'::text)$$,
  'the skipped bookings keep the claimed amount and store the reason'
);
select results_eq(
  $$select booking_id, data from public.booking_event
    where type = 'transfer_skipped' and booking_id::text like '00000000-0000-0000-000c-%'
    order by booking_id$$,
  $$values
    ('00000000-0000-0000-000c-000000000001'::uuid,
      '{"reason": "refunded_outside_app", "amount_cents": 18000}'::jsonb),
    ('00000000-0000-0000-000c-000000000002'::uuid,
      '{"reason": "disputed", "amount_cents": 18000}'::jsonb),
    ('00000000-0000-0000-000c-000000000005'::uuid,
      '{"reason": "refunded_outside_app", "amount_cents": 18000}'::jsonb)$$,
  'exactly one transfer_skipped event per skipped booking, with the reason and the amount'
);
select is(
  (select transfer_status from public.booking where id = '00000000-0000-0000-000c-000000000004'),
  'pending', 'the refused skip changes nothing'
);

-- note_transfer_error -----------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select is(
  public.note_transfer_error('00000000-0000-0000-000c-000000000003', 'Stripe error (api_error)'),
  'noted', 'the 1st failure is noted'
);
select is(
  public.note_transfer_error('00000000-0000-0000-000c-000000000003', 'Stripe error (api_error)'),
  'noted', 'the 2nd failure is noted'
);
select is(
  public.note_transfer_error('00000000-0000-0000-000c-000000000003', 'transfer group mismatch'),
  'failed', 'the 3rd failure moves the booking to failed'
);
select is(
  public.note_transfer_error('00000000-0000-0000-000c-000000000003', 'again'),
  'not_pending', 'a 4th call changes nothing'
);
reset role;
select results_eq(
  $$select transfer_status, transfer_failures, transfer_last_error
    from public.booking where id = '00000000-0000-0000-000c-000000000003'$$,
  $$values ('failed'::text, 3, 'transfer group mismatch'::text)$$,
  'the booking is failed after 3 failures, with the last error'
);
select results_eq(
  $$select type, data from public.booking_event
    where booking_id = '00000000-0000-0000-000c-000000000003'$$,
  $$values ('transfer_failed'::text, '{"failures": 3}'::jsonb)$$,
  'exactly one transfer_failed event, without the error text'
);

-- failed is final ---------------------------------------------------------------------------------
update public.booking set transfer_claimed_at = now() - interval '2 hours'
  where id = '00000000-0000-0000-000c-000000000003';
select set_config('role', 'service_role', true);
select is_empty(
  $$select * from public.claim_due_transfers(50, '00000000-0000-0000-0000-00000000000a')
    where booking_id in ('00000000-0000-0000-000c-000000000003',
      '00000000-0000-0000-000c-000000000001', '00000000-0000-0000-000c-000000000005')$$,
  'a failed or skipped booking is never claimed'
);
reset role;
select throws_ok(
  $$update public.booking set transfer_status = 'pending'
    where id = '00000000-0000-0000-000c-000000000003'$$,
  '23514', null, 'failed never moves back to pending'
);
select throws_ok(
  $$update public.booking set transfer_status = 'none', transfer_last_error = 'x'
    where id = '00000000-0000-0000-000c-000000000003'$$,
  '23514', null, 'failed never moves back to none'
);
select throws_ok(
  $$update public.booking set transfer_status = 'failed'
    where id = '00000000-0000-0000-000c-000000000005'$$,
  '23514', null, 'skipped never moves to failed'
);
select throws_ok(
  $$update public.booking set transfer_failures = -1
    where id = '00000000-0000-0000-000c-000000000004'$$,
  '23514', null, 'transfer_failures is never negative'
);
select throws_ok(
  $$insert into public.booking_event (tenant_id, booking_id, type)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-000c-000000000004', 'nope')$$,
  '23514', null, 'booking_event_type_check still refuses an unknown type'
);

-- Grants ------------------------------------------------------------------------------------------
select tests.authenticate_as_anon();
select throws_ok(
  $$select public.skip_transfer('00000000-0000-0000-000c-000000000004', 'disputed')$$,
  '42501', null, 'anon cannot call skip_transfer'
);
select throws_ok(
  $$select public.note_transfer_error('00000000-0000-0000-000c-000000000004', 'x')$$,
  '42501', null, 'anon cannot call note_transfer_error'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.skip_transfer('00000000-0000-0000-000c-000000000004', 'disputed')$$,
  '42501', null, 'a member cannot call skip_transfer'
);
select throws_ok(
  $$select public.note_transfer_error('00000000-0000-0000-000c-000000000004', 'x')$$,
  '42501', null, 'a member cannot call note_transfer_error'
);
select throws_ok(
  $$update public.booking set transfer_failures = 9
    where id = '00000000-0000-0000-000c-000000000004'$$,
  '42501', null, 'a member cannot update transfer_failures'
);
select tests.clear_authentication();

select * from finish();
rollback;
