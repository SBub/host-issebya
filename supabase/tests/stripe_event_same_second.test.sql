-- public.apply_stripe_event with two events of one subscription in the same `created` second
-- (issue #85). Stripe's `created` has a one-second resolution, so neither event is older than the
-- other: both apply and the last to arrive wins. Correct ordering within one second is out of
-- scope (tracked separately); this file only documents today's behaviour, so it passes before and
-- after the issue #85 fix.
begin;
select plan(6);
select tests.seed_two_tenants();

create temp table outcome (step text primary key, result text) on commit drop;
grant insert, select on outcome to service_role;

select set_config('role', 'service_role', true);
insert into outcome values ('link', public.apply_stripe_event(
  'evt_ss_1', 'checkout.session.completed', '2026-12-02 10:00:00+00', 'cus_ss', 'sub_ss', 'active',
  null, false, '00000000-0000-0000-0000-00000000000a'
));
insert into outcome values ('past_due', public.apply_stripe_event(
  'evt_ss_2', 'customer.subscription.updated', '2026-12-02 10:00:05+00', 'cus_ss', 'sub_ss',
  'past_due', null, false, null
));
insert into outcome values ('active after past_due', public.apply_stripe_event(
  'evt_ss_3', 'customer.subscription.updated', '2026-12-02 10:00:05+00', 'cus_ss', 'sub_ss',
  'active', null, false, null
));
reset role;

select is((select result from outcome where step = 'link'), 'applied', 'checkout links tenant A');
select results_eq(
  $$select result from outcome where step in ('past_due', 'active after past_due') order by step$$,
  $$values ('applied'::text), ('applied'::text)$$,
  'two events in the same second both apply'
);
select is(
  (select status from public.tenant_subscription where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  'active',
  'two events in the same second both apply; the last to arrive wins (ordering within one second is out of scope, see issue 85)'
);

select set_config('role', 'service_role', true);
insert into outcome values ('unpaid', public.apply_stripe_event(
  'evt_ss_4', 'customer.subscription.updated', '2026-12-02 10:00:10+00', 'cus_ss', 'sub_ss',
  'unpaid', null, false, null
));
insert into outcome values ('active after unpaid', public.apply_stripe_event(
  'evt_ss_5', 'customer.subscription.updated', '2026-12-02 10:00:10+00', 'cus_ss', 'sub_ss',
  'active', null, false, null
));
reset role;

select results_eq(
  $$select result from outcome where step in ('unpaid', 'active after unpaid') order by step$$,
  $$values ('applied'::text), ('applied'::text)$$,
  'an unpaid then an active event in the same second both apply'
);
select is(
  (select status from public.tenant_subscription where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  'active',
  'the active event that arrived last is stored'
);
select is(
  (select plan from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'pro',
  'the last event to arrive sets the plan'
);

select * from finish();
rollback;
