-- The platform fee (issue #263, D5): the rate is 10 percent, signed-in users read it through
-- public.platform_fee_bps and anon cannot, and the fee expression of create_booking_hold truncates
-- to whole cents. The snapshot of a real hold is in booking_hold.test.sql; the same totals are
-- compared with the web helper in apps/web/tests/integration/platform-fee.integration.test.ts.
begin;
select plan(7);
select tests.seed_two_tenants();

select is(private.platform_fee_bps(), 1000, 'the platform fee is 1000 basis points');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(public.platform_fee_bps(), 1000, 'a signed-in user reads the current rate');
select tests.clear_authentication();

select ok(
  has_function_privilege('authenticated', 'public.platform_fee_bps()', 'execute'),
  'authenticated may execute platform_fee_bps'
);
select ok(
  not has_function_privilege('anon', 'public.platform_fee_bps()', 'execute'),
  'anon may not execute platform_fee_bps'
);
select ok(
  not has_function_privilege('service_role', 'public.platform_fee_bps()', 'execute'),
  'service_role may not execute platform_fee_bps'
);

select tests.authenticate_as_anon();
select throws_ok(
  'select public.platform_fee_bps()',
  '42501', null,
  'a call as anon is refused'
);
select tests.clear_authentication();

select results_eq(
  $$
    select total, fee, total - fee
    from (
      select total, (total * private.platform_fee_bps()) / 10000 as fee
      from unnest(array[0, 1, 9, 10, 1085, 3255, 10800, 11111, 99999, 10000000]::bigint[])
        as t (total)
    ) as f
    order by total
  $$,
  $$
    values
      (0::bigint, 0::bigint, 0::bigint),
      (1, 0, 1),
      (9, 0, 9),
      (10, 1, 9),
      (1085, 108, 977),
      (3255, 325, 2930),
      (10800, 1080, 9720),
      (11111, 1111, 10000),
      (99999, 9999, 90000),
      (10000000, 1000000, 9000000)
  $$,
  'the fee is truncated to whole cents and the payout is the rest'
);

select * from finish();
rollback;
