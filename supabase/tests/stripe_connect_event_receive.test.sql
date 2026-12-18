-- Connect events recorded before the Stripe read (issue #200, D2, D4): receive_stripe_connect_event
-- (received for a new or unfinished id, duplicate for a finished one), fail_stripe_connect_event
-- (the failed outcome), apply_stripe_account_state on a received event (applied, not duplicate)
-- and without one (unchanged), and grants.
begin;
select plan(17);
select tests.seed_two_tenants();

select set_config('role', 'service_role', true);
select is(
  public.receive_stripe_connect_event('evt_rcv_1', 'acct_rcv_a'),
  'received', 'a new event id is received'
);
select is(
  public.receive_stripe_connect_event('evt_rcv_1', 'acct_rcv_a'),
  'received', 'an unfinished event id is received again (its earlier attempt did not finish)'
);
select is(
  public.apply_stripe_account_state(
    'evt_rcv_1', now(), 'acct_rcv_a', '00000000-0000-0000-0000-00000000000a', true, true, true, null
  ),
  'applied', 'a received event is applied, not answered as a duplicate'
);
select is(
  public.receive_stripe_connect_event('evt_rcv_1', 'acct_rcv_a'),
  'duplicate', 'a finished event id is a duplicate'
);
select is(
  public.fail_stripe_connect_event('evt_rcv_1'),
  false, 'an applied event is never marked failed'
);

select is(
  public.receive_stripe_connect_event('evt_rcv_2', 'acct_rcv_gone'),
  'received', 'a second event is received'
);
select is(
  public.fail_stripe_connect_event('evt_rcv_2'), true, 'a received event is marked failed'
);
select is(
  public.receive_stripe_connect_event('evt_rcv_2', 'acct_rcv_gone'),
  'duplicate', 'a failed event is a duplicate'
);
select is(
  public.apply_stripe_account_state(
    'evt_rcv_2', now(), 'acct_rcv_gone', null, true, true, true, null
  ),
  'duplicate', 'a failed event is never applied'
);
select is(
  public.fail_stripe_connect_event('evt_rcv_unknown'), false, 'an unknown event is not marked'
);

-- Without a prior receive, apply_stripe_account_state behaves as before.
select is(
  public.apply_stripe_account_state(
    'evt_rcv_3', now(), 'acct_rcv_a', null, false, true, true, null
  ),
  'applied', 'an event applied without a receive is applied'
);
select is(
  public.apply_stripe_account_state(
    'evt_rcv_3', now(), 'acct_rcv_a', null, false, true, true, null
  ),
  'duplicate', 'and is a duplicate the second time'
);
select throws_ok(
  $$select public.receive_stripe_connect_event(null, 'acct_rcv_a')$$,
  '22004', null, 'a null event id raises 22004'
);
reset role;

select results_eq(
  $$select event_id, type, stripe_object_id, outcome, processed_at is not null
    from public.stripe_event where event_id like 'evt_rcv_%' order by event_id$$,
  $$values
    ('evt_rcv_1'::text, 'account.updated'::text, 'acct_rcv_a'::text, 'applied'::text, true),
    ('evt_rcv_2', 'account.updated', 'acct_rcv_gone', 'failed', true),
    ('evt_rcv_3', 'account.updated', 'acct_rcv_a', 'applied', true)$$,
  'one stripe_event row per event with its outcome'
);
select results_eq(
  $$select stripe_account_id, stripe_account_transfers_active from public.tenant
    where id = '00000000-0000-0000-0000-00000000000a'$$,
  $$values ('acct_rcv_a'::text, false)$$,
  'the received event linked the account and the later event applied its state'
);

-- Grants ------------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.receive_stripe_connect_event('evt_forged', 'acct_forged')$$,
  '42501', null, 'a member cannot call receive_stripe_connect_event'
);
select throws_ok(
  $$select public.fail_stripe_connect_event('evt_rcv_1')$$,
  '42501', null, 'a member cannot call fail_stripe_connect_event'
);
select tests.clear_authentication();

select * from finish();
rollback;
