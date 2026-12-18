-- The hold sweeper's stuck alert (issue #200, D2, D4, D5, D6): the 5th failure in a row of
-- record_sweeper_failure queues exactly one host_payment_check_stuck email per booking (dedupe
-- key sweeper-stuck-<booking_id>), last_error_code, the two-argument call, the email context
-- outbox_payment_check_stuck_email, and grants.
begin;
select plan(15);
select tests.seed_two_tenants();

select has_column(
  'public', 'booking_sweeper_failure', 'last_error_code', 'booking_sweeper_failure has last_error_code'
);

insert into public.booking (
  id, tenant_id, property_unit_id, guest_id, start_date, end_date, guests_count, status,
  hold_expires_at, nightly, total_cents, currency, client_request_id
) values (
  '00000000-0000-0000-000e-0000000000a1', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0003-0000000000d1',
  '2027-03-10', '2027-03-12', 2, 'hold', now() - interval '30 minutes',
  '[{}, {}]', 20000, 'EUR', gen_random_uuid()
);

select set_config('role', 'service_role', true);
select is(
  (select array_agg(public.record_sweeper_failure(
    '00000000-0000-0000-000e-0000000000a1', 'invalid_request_error', 'resource_missing'
  )) from generate_series(1, 4)),
  array[1, 2, 3, 4], 'four failures are counted'
);
reset role;
select is_empty(
  $$select 1 from public.outbox where kind = 'host_payment_check_stuck'$$,
  'four failures queue no email'
);
select results_eq(
  $$select last_error_type, last_error_code from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000e-0000000000a1'$$,
  $$values ('invalid_request_error'::text, 'resource_missing'::text)$$,
  'the three-argument call stores the type and the code'
);

select set_config('role', 'service_role', true);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000e-0000000000a1', 'api_error'),
  5, 'the two-argument call still works and counts the 5th failure'
);
reset role;
select results_eq(
  $$select tenant_id, payload, dedupe_key from public.outbox where kind = 'host_payment_check_stuck'$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid,
    '{"tenant_id": "00000000-0000-0000-0000-00000000000a", "booking_id": "00000000-0000-0000-000e-0000000000a1"}'::jsonb,
    'sweeper-stuck-00000000-0000-0000-000e-0000000000a1'::text)$$,
  'the 5th failure queues exactly one host_payment_check_stuck email'
);
select results_eq(
  $$select last_error_type, last_error_code from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000e-0000000000a1'$$,
  $$values ('api_error'::text, null::text)$$,
  'the two-argument call stores no code'
);

select set_config('role', 'service_role', true);
select is(
  public.record_sweeper_failure('00000000-0000-0000-000e-0000000000a1', 'api_error', repeat('c', 300)),
  6, 'the 6th failure is counted'
);
reset role;
select is(
  (select count(*)::integer from public.outbox where kind = 'host_payment_check_stuck'),
  1, 'the 6th failure queues no second email'
);
select is(
  (select char_length(last_error_code) from public.booking_sweeper_failure
    where booking_id = '00000000-0000-0000-000e-0000000000a1'),
  100, 'the code is cut to 100 characters'
);
select is(
  (select status from public.booking where id = '00000000-0000-0000-000e-0000000000a1'),
  'hold', 'nothing is released automatically'
);

-- outbox_payment_check_stuck_email ----------------------------------------------------------------
select set_config('role', 'service_role', true);
select results_eq(
  $$select recipients, tenant_name, unit_name, start_date, end_date, still_stuck
    from public.outbox_payment_check_stuck_email('00000000-0000-0000-000e-0000000000a1')$$,
  $$values (array['owner-a@test.local']::text[], 'Tenant A'::text, 'Unit A'::text,
    '2027-03-10'::date, '2027-03-12'::date, true)$$,
  'the email goes to the owners with the unit and the stay, still stuck'
);
select public.clear_sweeper_failure('00000000-0000-0000-000e-0000000000a1');
select is(
  (select still_stuck
    from public.outbox_payment_check_stuck_email('00000000-0000-0000-000e-0000000000a1')),
  false, 'still_stuck is false once the failures are cleared'
);
select is_empty(
  $$select * from public.outbox_payment_check_stuck_email('00000000-0000-0000-000e-0000000009ff')$$,
  'no row for an unknown booking'
);
reset role;

-- Grants ------------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select * from public.outbox_payment_check_stuck_email('00000000-0000-0000-000e-0000000000a1')$$,
  '42501', null, 'a member cannot call outbox_payment_check_stuck_email'
);
select tests.clear_authentication();

select * from finish();
rollback;
