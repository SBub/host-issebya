-- A refund not made because the charge is disputed in Stripe (issue #225, D5, D6):
-- record_booking_refund_disputed logs payment_failed {reason: refund_failed, cause: disputed}
-- once, queues exactly one host_refund_disputed email (dedupe key refund-disputed-<booking_id>),
-- stops claim_stale_refunds from re-sending the refund, leaves any other payment alone; the email
-- context outbox_refund_disputed_email, and grants.
begin;
select plan(16);
select tests.seed_two_tenants();

-- Fixture -----------------------------------------------------------------------------------------
-- k1 expired with a refund_pending payment (the disputed one); k2 confirmed and paid.
insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  hold_expires_at, nightly, total_cents, currency, client_request_id
)
select v.id::uuid, '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0002-00000000000a',
  '00000000-0000-0000-0003-0000000000d1', v.s::date, v.e::date, 2, v.status, null,
  '[{}, {}]', 20000, 'EUR', gen_random_uuid()
from (values
  ('00000000-0000-0000-000e-0000000000d1', '2030-03-10', '2030-03-12', 'expired'),
  ('00000000-0000-0000-000e-0000000000d2', '2030-04-10', '2030-04-12', 'confirmed')
) as v (id, s, e, status);

insert into public.payment (
  id, tenant_id, booking_id, stripe_checkout_session_id, stripe_payment_intent_id,
  stripe_charge_id, amount_cents, currency, status, paid_at
) values
  ('00000000-0000-0000-000d-0000000000d1', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000e-0000000000d1', 'cs_d1', 'pi_d1', 'ch_d1', 20000, 'EUR',
    'refund_pending', now()),
  ('00000000-0000-0000-000d-0000000000d2', '00000000-0000-0000-0000-00000000000a',
    '00000000-0000-0000-000e-0000000000d2', 'cs_d2', 'pi_d2', 'ch_d2', 20000, 'EUR', 'paid', now());

alter table public.payment disable trigger payment_set_updated_at;
update public.payment set updated_at = now() - interval '11 minutes'
  where id = '00000000-0000-0000-000d-0000000000d1';
alter table public.payment enable trigger payment_set_updated_at;

-- record_booking_refund_disputed ------------------------------------------------------------------
set local role service_role;
select is(
  public.record_booking_refund_disputed('00000000-0000-0000-000e-0000000000d1'),
  true, 'a refund_pending payment is marked disputed'
);
reset role;
select results_eq(
  $$select tenant_id, data from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000d1' and type = 'payment_failed'$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid,
    '{"reason": "refund_failed", "cause": "disputed"}'::jsonb)$$,
  'one payment_failed {reason: refund_failed, cause: disputed} event'
);
select results_eq(
  $$select tenant_id, payload, dedupe_key from public.outbox where kind = 'host_refund_disputed'$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid,
    '{"tenant_id": "00000000-0000-0000-0000-00000000000a", "booking_id": "00000000-0000-0000-000e-0000000000d1"}'::jsonb,
    'refund-disputed-00000000-0000-0000-000e-0000000000d1'::text)$$,
  'one host_refund_disputed email is queued'
);
select is(
  (select status from public.payment where id = '00000000-0000-0000-000d-0000000000d1'),
  'refund_pending', 'the payment stays refund_pending'
);

set local role service_role;
select is(
  public.record_booking_refund_disputed('00000000-0000-0000-000e-0000000000d1'),
  true, 'a second call still reports the disputed payment'
);
reset role;
select is(
  (select count(*)::integer from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000d1' and type = 'payment_failed'),
  1, 'a second call adds no event'
);
select is(
  (select count(*)::integer from public.outbox where kind = 'host_refund_disputed'),
  1, 'a second call queues no second email'
);

set local role service_role;
select is(
  (select count(*)::integer from public.claim_stale_refunds(200)
    where booking_id = '00000000-0000-0000-000e-0000000000d1'),
  0, 'claim_stale_refunds does not re-send a disputed refund'
);
select is(
  public.record_booking_refund_disputed('00000000-0000-0000-000e-0000000000d2'),
  false, 'a paid payment is not marked disputed'
);
select is(
  public.record_booking_refund_disputed('00000000-0000-0000-000e-0000000009ff'),
  false, 'an unknown booking returns false'
);
reset role;
select is_empty(
  $$select 1 from public.booking_event
    where booking_id = '00000000-0000-0000-000e-0000000000d2' and type = 'payment_failed'
  union all
  select 1 from public.outbox where dedupe_key = 'refund-disputed-00000000-0000-0000-000e-0000000000d2'$$,
  'a paid payment gets no event and no email'
);

set local role service_role;
select throws_ok(
  $$select public.record_booking_refund_disputed(null)$$,
  '22004', null, 'a null booking_id raises 22004'
);

-- outbox_refund_disputed_email --------------------------------------------------------------------
select results_eq(
  $$select recipients, tenant_name, unit_name, start_date, end_date
    from public.outbox_refund_disputed_email('00000000-0000-0000-000e-0000000000d1')$$,
  $$values (array['owner-a@test.local']::text[], 'Tenant A'::text, 'Unit A'::text,
    '2030-03-10'::date, '2030-03-12'::date)$$,
  'the email goes to the owners with the unit and the stay'
);
select is_empty(
  $$select * from public.outbox_refund_disputed_email('00000000-0000-0000-000e-0000000009ff')$$,
  'no row for an unknown booking'
);
reset role;

-- Grants ------------------------------------------------------------------------------------------
select ok(
  not has_function_privilege('anon', 'public.record_booking_refund_disputed(uuid)', 'execute')
    and not has_function_privilege(
      'authenticated', 'public.record_booking_refund_disputed(uuid)', 'execute'
    ),
  'anon and authenticated cannot execute record_booking_refund_disputed'
);
select ok(
  not has_function_privilege('anon', 'public.outbox_refund_disputed_email(uuid)', 'execute')
    and not has_function_privilege(
      'authenticated', 'public.outbox_refund_disputed_email(uuid)', 'execute'
    ),
  'anon and authenticated cannot execute outbox_refund_disputed_email'
);

select * from finish();
rollback;
