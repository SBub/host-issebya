-- Stripe Connect onboarding (issue #161, D2, D4, D5): the tenant readiness columns,
-- apply_stripe_account_state, private.tenant_can_take_bookings and public.tenant_bookings_ready.
-- Only the service role writes the account and its readiness, an event is applied at most once and
-- never out of order, a linked tenant is never relinked, and only members learn whether a tenant is
-- bookable.
begin;
select plan(60);
select tests.seed_two_tenants();

-- Outcomes recorded as the service role, asserted as postgres.
create temp table outcome (step text primary key, result text) on commit drop;
grant insert, select on outcome to service_role;

-- Schema -----------------------------------------------------------------------------------------

select has_column('public', 'tenant', 'stripe_account_transfers_active', 'tenant has stripe_account_transfers_active');
select col_type_is('public', 'tenant', 'stripe_account_transfers_active', 'boolean', 'transfers_active is boolean');
select col_default_is('public', 'tenant', 'stripe_account_transfers_active', 'false', 'transfers_active defaults to false');
select has_column('public', 'tenant', 'stripe_account_payouts_enabled', 'tenant has stripe_account_payouts_enabled');
select col_type_is('public', 'tenant', 'stripe_account_payouts_enabled', 'boolean', 'payouts_enabled is boolean');
select col_default_is('public', 'tenant', 'stripe_account_payouts_enabled', 'false', 'payouts_enabled defaults to false');
select has_column('public', 'tenant', 'stripe_account_details_submitted', 'tenant has stripe_account_details_submitted');
select col_type_is('public', 'tenant', 'stripe_account_details_submitted', 'boolean', 'details_submitted is boolean');
select col_default_is('public', 'tenant', 'stripe_account_details_submitted', 'false', 'details_submitted defaults to false');
select has_column('public', 'tenant', 'stripe_account_disabled_reason', 'tenant has stripe_account_disabled_reason');
select col_type_is('public', 'tenant', 'stripe_account_disabled_reason', 'text', 'disabled_reason is text');
select has_column('public', 'tenant', 'stripe_account_synced_at', 'tenant has stripe_account_synced_at');
select col_type_is('public', 'tenant', 'stripe_account_synced_at', 'timestamp with time zone', 'synced_at is timestamptz');

-- Owners cannot write the account or its readiness -----------------------------------------------

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$update public.tenant set stripe_account_id = 'acct_forged' where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'an owner cannot set stripe_account_id'
);
select throws_ok(
  $$update public.tenant set stripe_account_transfers_active = true where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'an owner cannot set stripe_account_transfers_active'
);
select throws_ok(
  $$update public.tenant set stripe_account_payouts_enabled = true where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'an owner cannot set stripe_account_payouts_enabled'
);
select throws_ok(
  $$update public.tenant set stripe_account_details_submitted = true where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'an owner cannot set stripe_account_details_submitted'
);
select throws_ok(
  $$update public.tenant set stripe_account_disabled_reason = null where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'an owner cannot set stripe_account_disabled_reason'
);
select throws_ok(
  $$update public.tenant set stripe_account_synced_at = now() where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null, 'an owner cannot set stripe_account_synced_at'
);
select results_eq(
  $$select stripe_account_transfers_active, stripe_account_payouts_enabled,
      stripe_account_details_submitted
    from public.tenant where id = '00000000-0000-0000-0000-00000000000a'$$,
  $$values (false, false, false)$$,
  'an owner reads the readiness of their own tenant'
);
select is_empty(
  $$select stripe_account_synced_at from public.tenant where id = '00000000-0000-0000-0000-00000000000b'$$,
  'an owner reads no readiness of another tenant'
);
select throws_ok(
  $$select public.apply_stripe_account_state(
    'evt_forged', now(), 'acct_forged', '00000000-0000-0000-0000-00000000000a', true, true, true, null
  )$$,
  '42501', null, 'an owner cannot call apply_stripe_account_state'
);
select throws_ok(
  $$select private.tenant_can_take_bookings('00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'an owner cannot call private.tenant_can_take_bookings'
);
select tests.clear_authentication();

-- Function privileges ----------------------------------------------------------------------------

select ok(
  not has_function_privilege(
    'anon',
    'public.apply_stripe_account_state(text, timestamptz, text, uuid, boolean, boolean, boolean, text)',
    'execute'
  ),
  'anon cannot execute apply_stripe_account_state'
);
select ok(
  not has_function_privilege(
    'authenticated',
    'public.apply_stripe_account_state(text, timestamptz, text, uuid, boolean, boolean, boolean, text)',
    'execute'
  ),
  'authenticated cannot execute apply_stripe_account_state'
);
select ok(
  has_function_privilege(
    'service_role',
    'public.apply_stripe_account_state(text, timestamptz, text, uuid, boolean, boolean, boolean, text)',
    'execute'
  ),
  'service_role can execute apply_stripe_account_state'
);
select ok(
  not has_function_privilege('anon', 'private.tenant_can_take_bookings(uuid)', 'execute'),
  'anon cannot execute tenant_can_take_bookings'
);
select ok(
  not has_function_privilege('authenticated', 'private.tenant_can_take_bookings(uuid)', 'execute'),
  'authenticated cannot execute tenant_can_take_bookings'
);
select ok(
  not has_function_privilege('anon', 'public.tenant_bookings_ready(uuid)', 'execute'),
  'anon cannot execute tenant_bookings_ready'
);

-- First link, redelivery, ordering ---------------------------------------------------------------

select set_config('role', 'service_role', true);
insert into outcome values ('first', public.apply_stripe_account_state(
  'evt_c1', '2026-12-01 10:00:00+00', 'acct_a', '00000000-0000-0000-0000-00000000000a',
  false, false, true, 'requirements.pending_verification'
));
reset role;

select is((select result from outcome where step = 'first'), 'applied', 'the first event is applied');
select results_eq(
  $$select stripe_account_id, stripe_account_transfers_active, stripe_account_payouts_enabled,
      stripe_account_details_submitted, stripe_account_disabled_reason, stripe_account_synced_at
    from public.tenant where id = '00000000-0000-0000-0000-00000000000a'$$,
  $$values ('acct_a'::text, false, false, true, 'requirements.pending_verification'::text,
    '2026-12-01 10:00:00+00'::timestamptz)$$,
  'the hinted tenant is linked and its readiness stored'
);
select results_eq(
  $$select type, stripe_object_id, outcome, processed_at is not null from public.stripe_event
    where event_id = 'evt_c1'$$,
  $$values ('account.updated'::text, 'acct_a'::text, 'applied'::text, true)$$,
  'the event is recorded as an applied account.updated'
);

select set_config('role', 'service_role', true);
insert into outcome values ('again', public.apply_stripe_account_state(
  'evt_c1', '2026-12-01 10:00:00+00', 'acct_a', '00000000-0000-0000-0000-00000000000a',
  true, true, true, null
));
insert into outcome values ('older', public.apply_stripe_account_state(
  'evt_c2', '2026-12-01 09:59:59+00', 'acct_a', null, true, true, true, null
));
reset role;

select is((select result from outcome where step = 'again'), 'duplicate', 'the same event again is a duplicate');
select is(
  (select count(*)::int from public.stripe_event where event_id = 'evt_c1'),
  1,
  'a duplicate adds no stripe_event row'
);
select is((select result from outcome where step = 'older'), 'stale', 'an older state is stale');
select results_eq(
  $$select stripe_account_transfers_active, stripe_account_payouts_enabled,
      stripe_account_synced_at
    from public.tenant where id = '00000000-0000-0000-0000-00000000000a'$$,
  $$values (false, false, '2026-12-01 10:00:00+00'::timestamptz)$$,
  'a duplicate and a stale state change nothing'
);
select is(
  (select outcome from public.stripe_event where event_id = 'evt_c2'),
  'stale',
  'a stale event is recorded as stale'
);

select set_config('role', 'service_role', true);
insert into outcome values ('equal', public.apply_stripe_account_state(
  'evt_c3', '2026-12-01 10:00:00+00', 'acct_a', null, true, false, true, null
));
insert into outcome values ('api read', public.apply_stripe_account_state(
  null, '2026-12-01 10:05:00+00', 'acct_a', '00000000-0000-0000-0000-00000000000a',
  true, true, true, null
));
reset role;

select is((select result from outcome where step = 'equal'), 'applied', 'an equal as_of applies');
select is((select result from outcome where step = 'api read'), 'applied', 'an API read applies');
select results_eq(
  $$select stripe_account_transfers_active, stripe_account_payouts_enabled,
      stripe_account_disabled_reason, stripe_account_synced_at
    from public.tenant where id = '00000000-0000-0000-0000-00000000000a'$$,
  $$values (true, true, null::text, '2026-12-01 10:05:00+00'::timestamptz)$$,
  'the API read stores the newest readiness'
);
select is(
  (select count(*)::int from public.stripe_event where stripe_object_id = 'acct_a'),
  3,
  'an API read adds no stripe_event row'
);

-- Never relink -----------------------------------------------------------------------------------

select set_config('role', 'service_role', true);
insert into outcome values ('relink', public.apply_stripe_account_state(
  'evt_c4', '2026-12-01 11:00:00+00', 'acct_other', '00000000-0000-0000-0000-00000000000a',
  true, true, true, null
));
insert into outcome values ('hint ignored', public.apply_stripe_account_state(
  'evt_c5', '2026-12-01 11:00:00+00', 'acct_a', '00000000-0000-0000-0000-00000000000b',
  true, true, true, null
));
insert into outcome values ('no hint', public.apply_stripe_account_state(
  'evt_c6', '2026-12-01 11:00:00+00', 'acct_nobody', null, true, true, true, null
));
reset role;

select is(
  (select result from outcome where step = 'relink'),
  'unknown_account',
  'another account hinting a linked tenant is unknown_account'
);
select is(
  (select stripe_account_id from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'acct_a',
  'a linked tenant is never relinked'
);
select is(
  (select outcome from public.stripe_event where event_id = 'evt_c4'),
  'unknown_account',
  'unknown_account is stored as the event outcome'
);
select is((select result from outcome where step = 'hint ignored'), 'applied', 'a linked account ignores the hint');
select is(
  (select stripe_account_id from public.tenant where id = '00000000-0000-0000-0000-00000000000b'),
  null,
  'the hinted other tenant stays unlinked'
);
select is((select result from outcome where step = 'no hint'), 'unknown_account', 'an unknown account with no hint is unknown_account');

select throws_ok(
  $$update public.tenant set stripe_account_id = 'acct_a' where id = '00000000-0000-0000-0000-00000000000b'$$,
  '23505', null, 'two tenants cannot share one account'
);
select throws_ok(
  $$update public.stripe_event set outcome = 'bogus' where event_id = 'evt_c1'$$,
  '23514', null, 'the outcome check refuses an unknown value'
);

select set_config('role', 'service_role', true);
select throws_ok(
  $$select public.apply_stripe_account_state('evt_null', null, 'acct_a', null, true, true, true, null)$$,
  '22004', null, 'a null as_of is refused'
);
reset role;
select is_empty(
  $$select 1 from public.stripe_event where event_id = 'evt_null'$$,
  'a refused call records no event'
);

-- tenant_can_take_bookings -----------------------------------------------------------------------

select is(
  private.tenant_can_take_bookings('00000000-0000-0000-0000-00000000000b'),
  false,
  'no account: not bookable'
);
update public.tenant
  set stripe_account_id = 'acct_b', stripe_account_transfers_active = false,
    stripe_account_payouts_enabled = true
  where id = '00000000-0000-0000-0000-00000000000b';
select is(
  private.tenant_can_take_bookings('00000000-0000-0000-0000-00000000000b'),
  false,
  'transfers not active: not bookable'
);
update public.tenant
  set stripe_account_transfers_active = true, stripe_account_payouts_enabled = false
  where id = '00000000-0000-0000-0000-00000000000b';
select is(
  private.tenant_can_take_bookings('00000000-0000-0000-0000-00000000000b'),
  false,
  'payouts not enabled: not bookable'
);
update public.tenant
  set stripe_account_payouts_enabled = true
  where id = '00000000-0000-0000-0000-00000000000b';
select is(
  private.tenant_can_take_bookings('00000000-0000-0000-0000-00000000000b'),
  true,
  'transfers active and payouts enabled: bookable'
);
select is(
  private.tenant_can_take_bookings('00000000-0000-0000-0000-0000000000ff'),
  false,
  'an unknown tenant is not bookable'
);

-- tenant_bookings_ready --------------------------------------------------------------------------

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select is(
  public.tenant_bookings_ready('00000000-0000-0000-0000-00000000000a'),
  true,
  'the owner of A reads A''s readiness'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is(
  public.tenant_bookings_ready('00000000-0000-0000-0000-00000000000a'),
  true,
  'staff of A read A''s readiness'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is(
  public.tenant_bookings_ready('00000000-0000-0000-0000-00000000000a'),
  null,
  'the owner of B learns nothing about A'
);
select tests.authenticate_as_anon();
select throws_ok(
  $$select public.tenant_bookings_ready('00000000-0000-0000-0000-00000000000a')$$,
  '42501', null, 'anon cannot call tenant_bookings_ready'
);
select tests.clear_authentication();

select * from finish();
rollback;
