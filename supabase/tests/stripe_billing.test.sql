-- Stripe Billing (issue #60, D2, D4, D8): tenant.stripe_customer_id, tenant_subscription,
-- stripe_event and apply_stripe_event. An event is applied at most once and never out of order,
-- the subscription status sets the plan, the month's quota follows the plan and keeps used, members
-- read only their own subscription and only the service role writes.
begin;
select plan(67);
select tests.seed_two_tenants();

create temp table period on commit drop as select private.current_period_start() as start;

-- A's month so far on free: three replies used, nothing included.
insert into public.tenant_quota (tenant_id, period_start, included, overage_percent, used)
select '00000000-0000-0000-0000-00000000000a', start, 0, 10, 3 from period;

-- Outcomes recorded as the service role, asserted as postgres.
create temp table outcome (step text primary key, result text) on commit drop;
grant insert, select on outcome to service_role;

-- Schema -----------------------------------------------------------------------------------------

select has_table('public', 'tenant_subscription', 'table tenant_subscription exists');
select has_table('public', 'stripe_event', 'table stripe_event exists');
select col_is_pk('public', 'stripe_event', 'event_id', 'stripe_event.event_id is the primary key');
select col_is_unique(
  'public', 'tenant', array['stripe_customer_id'], 'tenant.stripe_customer_id is unique'
);
select col_is_unique(
  'public', 'tenant_subscription', array['stripe_subscription_id'],
  'tenant_subscription.stripe_subscription_id is unique'
);

-- Function privileges ----------------------------------------------------------------------------

select ok(
  not has_function_privilege(
    'anon',
    'public.apply_stripe_event(text, text, timestamptz, text, text, text, timestamptz, boolean, uuid)',
    'execute'
  ),
  'anon cannot execute apply_stripe_event'
);
select ok(
  not has_function_privilege(
    'authenticated',
    'public.apply_stripe_event(text, text, timestamptz, text, text, text, timestamptz, boolean, uuid)',
    'execute'
  ),
  'authenticated cannot execute apply_stripe_event'
);
select ok(
  has_function_privilege(
    'service_role',
    'public.apply_stripe_event(text, text, timestamptz, text, text, text, timestamptz, boolean, uuid)',
    'execute'
  ),
  'service_role can execute apply_stripe_event'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.apply_stripe_event(
    'evt_forged', 'customer.subscription.updated', now(), 'cus_forged', 'sub_forged', 'active',
    null, false, '00000000-0000-0000-0000-00000000000a'
  )$$,
  '42501', null,
  'an owner cannot call apply_stripe_event'
);
select tests.clear_authentication();

-- Checkout completed, then redelivery --------------------------------------------------------------

select set_config('role', 'service_role', true);
insert into outcome values ('checkout', public.apply_stripe_event(
  'evt_a1', 'checkout.session.completed', '2026-12-01 10:00:00+00', 'cus_a', 'sub_a1', 'active',
  null, false, '00000000-0000-0000-0000-00000000000a'
));
insert into outcome values ('checkout again', public.apply_stripe_event(
  'evt_a1', 'checkout.session.completed', '2026-12-01 10:00:00+00', 'cus_a', 'sub_a1', 'active',
  null, false, '00000000-0000-0000-0000-00000000000a'
));
reset role;

select is((select result from outcome where step = 'checkout'), 'applied', 'checkout is applied');
select is(
  (select stripe_customer_id from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'cus_a',
  'checkout links the customer to the hinted tenant'
);
select is(
  (select plan from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'pro',
  'an active subscription gives pro'
);
select results_eq(
  $$select q.included, q.overage_percent, q.used from public.tenant_quota q, period
    where q.tenant_id = '00000000-0000-0000-0000-00000000000a' and q.period_start = period.start$$,
  $$values (500, 10, 3)$$,
  'the upgrade moves the month''s quota to pro and keeps used'
);
select is(
  (select result from outcome where step = 'checkout again'),
  'duplicate',
  'the same event again is a duplicate'
);
select results_eq(
  $$select status, stripe_subscription_id, stripe_event_created from public.tenant_subscription
    where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  $$values ('active'::text, 'sub_a1'::text, '2026-12-01 10:00:00+00'::timestamptz)$$,
  'tenant_subscription holds the applied subscription'
);
select results_eq(
  $$select outcome, processed_at is not null from public.stripe_event where event_id = 'evt_a1'$$,
  $$values ('applied'::text, true)$$,
  'the event is recorded once as applied'
);

-- A redelivery after a manual plan change changes nothing.
update public.tenant set plan = 'free' where id = '00000000-0000-0000-0000-00000000000a';
select set_config('role', 'service_role', true);
insert into outcome values ('redelivery', public.apply_stripe_event(
  'evt_a1', 'checkout.session.completed', '2026-12-01 10:00:00+00', 'cus_a', 'sub_a1', 'active',
  null, false, '00000000-0000-0000-0000-00000000000a'
));
reset role;
select is((select result from outcome where step = 'redelivery'), 'duplicate', 'a redelivery is a duplicate');
select is(
  (select plan from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'free',
  'the redelivered event is not applied a second time'
);
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';

-- Status to plan, and ordering -------------------------------------------------------------------

select set_config('role', 'service_role', true);
insert into outcome values ('past_due', public.apply_stripe_event(
  'evt_a2', 'customer.subscription.updated', '2026-12-01 10:00:01+00', 'cus_a', 'sub_a1',
  'past_due', '2027-01-01 10:00:00+00', false, null
));
reset role;
select is((select result from outcome where step = 'past_due'), 'applied', 'past_due is applied');
select is(
  (select plan from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'pro',
  'past_due keeps pro'
);
select is(
  (select current_period_end from public.tenant_subscription
    where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  '2027-01-01 10:00:00+00'::timestamptz,
  'current_period_end is stored'
);

select set_config('role', 'service_role', true);
insert into outcome values ('deleted', public.apply_stripe_event(
  'evt_a3', 'customer.subscription.deleted', '2026-12-01 10:00:10+00', 'cus_a', 'sub_a1',
  'canceled', null, false, null
));
insert into outcome values ('older updated', public.apply_stripe_event(
  'evt_a4', 'customer.subscription.updated', '2026-12-01 10:00:05+00', 'cus_a', 'sub_a1', 'active',
  null, false, null
));
insert into outcome values ('same second updated', public.apply_stripe_event(
  'evt_a5', 'customer.subscription.updated', '2026-12-01 10:00:10+00', 'cus_a', 'sub_a1', 'active',
  null, false, null
));
reset role;

select is((select result from outcome where step = 'deleted'), 'applied', 'deleted is applied');
select is((select result from outcome where step = 'older updated'), 'stale', 'an older update is stale');
select is(
  (select result from outcome where step = 'same second updated'),
  'stale',
  'an update in the same second as the deletion never reactivates the subscription'
);
select is(
  (select plan from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'free',
  'a canceled subscription gives free, and stale events keep it'
);
select results_eq(
  $$select q.included, q.overage_percent, q.used from public.tenant_quota q, period
    where q.tenant_id = '00000000-0000-0000-0000-00000000000a' and q.period_start = period.start$$,
  $$values (0, 10, 3)$$,
  'the downgrade moves the month''s quota back to free and keeps used'
);
select results_eq(
  $$select outcome, processed_at is not null from public.stripe_event where event_id = 'evt_a4'$$,
  $$values ('stale'::text, true)$$,
  'a stale event is recorded as stale'
);
select is(
  (select status from public.tenant_subscription
    where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  'canceled',
  'the stored status stays canceled'
);

-- A new subscription replaces the ended one; the old one ending later is stale.
select set_config('role', 'service_role', true);
insert into outcome values ('new subscription', public.apply_stripe_event(
  'evt_a6', 'customer.subscription.created', '2026-12-01 10:00:20+00', 'cus_a', 'sub_a2', 'active',
  null, false, null
));
insert into outcome values ('old ends', public.apply_stripe_event(
  'evt_a7', 'customer.subscription.deleted', '2026-12-01 10:00:30+00', 'cus_a', 'sub_a1',
  'canceled', null, false, null
));
reset role;
select is(
  (select result from outcome where step = 'new subscription'),
  'applied',
  'a new subscription replaces an ended one'
);
select is((select result from outcome where step = 'old ends'), 'stale', 'an old subscription ending is stale');
select results_eq(
  $$select t.plan, s.stripe_subscription_id from public.tenant t
    join public.tenant_subscription s on s.tenant_id = t.id
    where t.id = '00000000-0000-0000-0000-00000000000a'$$,
  $$values ('pro'::text, 'sub_a2'::text)$$,
  'the current subscription and pro are kept'
);

select set_config('role', 'service_role', true);
insert into outcome values ('trialing', public.apply_stripe_event(
  'evt_a8', 'customer.subscription.updated', '2026-12-01 10:00:40+00', 'cus_a', 'sub_a2',
  'trialing', null, true, null
));
reset role;
select results_eq(
  $$select t.plan, s.cancel_at_period_end from public.tenant t
    join public.tenant_subscription s on s.tenant_id = t.id
    where t.id = '00000000-0000-0000-0000-00000000000a'$$,
  $$values ('pro'::text, true)$$,
  'trialing gives pro and cancel_at_period_end is stored'
);

select set_config('role', 'service_role', true);
insert into outcome values ('unpaid', public.apply_stripe_event(
  'evt_a9', 'customer.subscription.updated', '2026-12-01 10:00:50+00', 'cus_a', 'sub_a2', 'unpaid',
  null, false, null
));
reset role;
select is(
  (select plan from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'free',
  'unpaid gives free'
);

select set_config('role', 'service_role', true);
insert into outcome values ('active again', public.apply_stripe_event(
  'evt_a10', 'customer.subscription.updated', '2026-12-01 10:01:00+00', 'cus_a', 'sub_a2',
  'active', null, false, null
));
insert into outcome values ('expired', public.apply_stripe_event(
  'evt_a11', 'customer.subscription.updated', '2026-12-01 10:01:10+00', 'cus_a', 'sub_a2',
  'incomplete_expired', null, false, null
));
reset role;
select is(
  (select result from outcome where step = 'active again'),
  'applied',
  'an unpaid subscription paid again is applied'
);
select is(
  (select plan from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'free',
  'incomplete_expired gives free'
);

-- Unknown customer, foreign hint, unpaid checkout ------------------------------------------------

select set_config('role', 'service_role', true);
insert into outcome values ('unknown', public.apply_stripe_event(
  'evt_x1', 'customer.subscription.updated', '2026-12-01 10:00:00+00', 'cus_unknown', 'sub_x',
  'active', null, false, null
));
insert into outcome values ('foreign hint', public.apply_stripe_event(
  'evt_x2', 'checkout.session.completed', '2026-12-01 10:00:00+00', 'cus_other', 'sub_y', 'active',
  null, false, '00000000-0000-0000-0000-00000000000a'
));
insert into outcome values ('unpaid checkout', public.apply_stripe_event(
  'evt_b1', 'checkout.session.completed', '2026-12-01 10:00:00+00', 'cus_b', null, null, null,
  false, '00000000-0000-0000-0000-00000000000b'
));
reset role;

select is((select result from outcome where step = 'unknown'), 'unknown_customer', 'an unknown customer is reported');
select is_empty(
  $$select 1 from public.tenant_subscription where stripe_subscription_id in ('sub_x', 'sub_y')$$,
  'an unknown customer stores no subscription'
);
select results_eq(
  $$select outcome, processed_at is not null from public.stripe_event where event_id = 'evt_x1'$$,
  $$values ('unknown_customer'::text, true)$$,
  'an unknown customer event is recorded as processed'
);
select is(
  (select result from outcome where step = 'foreign hint'),
  'unknown_customer',
  'a hint naming a tenant linked to another customer is not followed'
);
select is(
  (select stripe_customer_id from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'cus_a',
  'the tenant keeps its customer'
);
select is((select result from outcome where step = 'unpaid checkout'), 'ignored', 'an unpaid checkout is ignored');
select results_eq(
  $$select stripe_customer_id, plan from public.tenant where id = '00000000-0000-0000-0000-00000000000b'$$,
  $$values ('cus_b'::text, 'free'::text)$$,
  'an unpaid checkout links the customer and keeps the plan'
);

-- B subscribes.
select set_config('role', 'service_role', true);
insert into outcome values ('b subscribes', public.apply_stripe_event(
  'evt_b2', 'customer.subscription.created', '2026-12-01 10:00:00+00', 'cus_b', 'sub_b', 'active',
  '2027-01-01 10:00:00+00', false, null
));
reset role;
select is((select result from outcome where step = 'b subscribes'), 'applied', 'B subscribes');

-- Checkout after the subscription event keeps the renewal date (issue #83).
select set_config('role', 'service_role', true);
insert into outcome values ('b checkout', public.apply_stripe_event(
  'evt_b3', 'checkout.session.completed', '2026-12-01 10:00:01+00', 'cus_b', 'sub_b', 'active',
  null, false, '00000000-0000-0000-0000-00000000000b'
));
reset role;
select is(
  (select result from outcome where step = 'b checkout'),
  'applied',
  'a checkout after the subscription event is applied'
);
select results_eq(
  $$select current_period_end, cancel_at_period_end, stripe_event_created
    from public.tenant_subscription where tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  $$values ('2027-01-01 10:00:00+00'::timestamptz, false, '2026-12-01 10:00:01+00'::timestamptz)$$,
  'a checkout keeps the renewal date the subscription event stored'
);

select set_config('role', 'service_role', true);
insert into outcome values ('b cancel at end', public.apply_stripe_event(
  'evt_b4', 'customer.subscription.updated', '2026-12-01 10:00:02+00', 'cus_b', 'sub_b', 'active',
  '2027-01-01 10:00:00+00', true, null
));
insert into outcome values ('b late checkout', public.apply_stripe_event(
  'evt_b5', 'checkout.session.completed', '2026-12-01 10:00:02+00', 'cus_b', 'sub_b', 'active',
  null, false, '00000000-0000-0000-0000-00000000000b'
));
reset role;
select is(
  (select result from outcome where step = 'b late checkout'),
  'applied',
  'a same-second checkout after an update is applied'
);
select results_eq(
  $$select current_period_end, cancel_at_period_end
    from public.tenant_subscription where tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  $$values ('2027-01-01 10:00:00+00'::timestamptz, true)$$,
  'a checkout keeps cancel_at_period_end the subscription event stored'
);

-- A checkout keeps a trialing status (issue #99).
select set_config('role', 'service_role', true);
insert into outcome values ('b trialing', public.apply_stripe_event(
  'evt_b6', 'customer.subscription.updated', '2026-12-01 10:00:03+00', 'cus_b', 'sub_b', 'trialing',
  '2027-01-01 10:00:00+00', false, null
));
insert into outcome values ('b trialing checkout', public.apply_stripe_event(
  'evt_b7', 'checkout.session.completed', '2026-12-01 10:00:03+00', 'cus_b', 'sub_b', 'active',
  null, false, '00000000-0000-0000-0000-00000000000b'
));
reset role;
select is(
  (select result from outcome where step = 'b trialing checkout'),
  'applied',
  'a checkout after a trialing update is applied'
);
select results_eq(
  $$select s.status, t.plan from public.tenant_subscription s join public.tenant t on t.id = s.tenant_id
    where s.tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  $$values ('trialing'::text, 'pro'::text)$$,
  'a checkout keeps the trialing status and pro'
);

-- A checkout still activates any other status.
select set_config('role', 'service_role', true);
insert into outcome values ('b incomplete', public.apply_stripe_event(
  'evt_b8', 'customer.subscription.updated', '2026-12-01 10:00:04+00', 'cus_b', 'sub_b', 'incomplete',
  null, false, null
));
insert into outcome values ('b incomplete checkout', public.apply_stripe_event(
  'evt_b9', 'checkout.session.completed', '2026-12-01 10:00:04+00', 'cus_b', 'sub_b', 'active',
  null, false, '00000000-0000-0000-0000-00000000000b'
));
reset role;
select results_eq(
  $$select s.status, t.plan from public.tenant_subscription s join public.tenant t on t.id = s.tenant_id
    where s.tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  $$values ('active'::text, 'pro'::text)$$,
  'a checkout after an incomplete status activates the subscription and gives pro'
);

-- Unique constraints -----------------------------------------------------------------------------

select throws_ok(
  $$insert into public.stripe_event (event_id, type) values ('evt_a1', 'checkout.session.completed')$$,
  '23505', null,
  'an event id is stored once'
);
select throws_ok(
  $$update public.tenant set stripe_customer_id = 'cus_a' where id = '00000000-0000-0000-0000-00000000000b'$$,
  '23505', null,
  'a Stripe customer belongs to one tenant'
);
select throws_ok(
  $$update public.tenant_subscription set stripe_subscription_id = 'sub_a2'
    where tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  '23505', null,
  'a Stripe subscription belongs to one tenant'
);

-- RLS and grants ---------------------------------------------------------------------------------

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  'select tenant_id from public.tenant_subscription',
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid)$$,
  'owner A reads only A''s subscription'
);
select throws_ok(
  $$insert into public.tenant_subscription (tenant_id, stripe_subscription_id, status, stripe_event_created)
    values ('00000000-0000-0000-0000-00000000000a', 'sub_forged', 'active', now())$$,
  '42501', null,
  'owner A cannot insert a subscription'
);
select throws_ok(
  $$update public.tenant_subscription set status = 'active'$$,
  '42501', null,
  'owner A cannot update a subscription'
);
select throws_ok(
  $$delete from public.tenant_subscription$$,
  '42501', null,
  'owner A cannot delete a subscription'
);
select throws_ok(
  $$select * from public.stripe_event$$,
  '42501', null,
  'owner A cannot read stripe_event'
);
select throws_ok(
  $$insert into public.stripe_event (event_id, type) values ('evt_forged', 'x')$$,
  '42501', null,
  'owner A cannot write stripe_event'
);
select throws_ok(
  $$update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null,
  'owner A cannot set the plan'
);
select throws_ok(
  $$update public.tenant set stripe_customer_id = 'cus_forged'
    where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null,
  'owner A cannot set the Stripe customer'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  'select tenant_id from public.tenant_subscription',
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid)$$,
  'staff A reads A''s subscription'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select results_eq(
  'select tenant_id from public.tenant_subscription',
  $$values ('00000000-0000-0000-0000-00000000000b'::uuid)$$,
  'owner B reads only B''s subscription, never A''s'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty('select 1 from public.tenant_subscription', 'a stranger reads no subscription');

select tests.authenticate_as_anon();
select throws_ok(
  $$select * from public.tenant_subscription$$,
  '42501', null,
  'anon cannot read tenant_subscription'
);
select throws_ok(
  $$select * from public.stripe_event$$,
  '42501', null,
  'anon cannot read stripe_event'
);
select tests.clear_authentication();

-- Quota follow without a row this month ------------------------------------------------------------

update public.tenant set plan = 'free' where id = '00000000-0000-0000-0000-00000000000b';
select is_empty(
  $$select 1 from public.tenant_quota where tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  'a plan change creates no quota row'
);

select * from finish();
rollback;
