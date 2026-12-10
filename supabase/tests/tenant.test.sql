-- Tenant isolation for public.tenant: members read their own tenant, only owners update it,
-- nobody inserts directly (create_tenant only) or deletes it.
begin;
select plan(19);
select tests.seed_two_tenants();

-- Owner A ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select results_eq(
  $$select id from public.tenant$$,
  array['00000000-0000-0000-0000-00000000000a'::uuid],
  'owner A sees exactly tenant A'
);
select is_empty(
  $$select id from public.tenant where id = '00000000-0000-0000-0000-00000000000b'$$,
  'owner A cannot read tenant B by id'
);
select is_empty(
  $$update public.tenant set name = 'Hacked' where id = '00000000-0000-0000-0000-00000000000b'
    returning id$$,
  'owner A updating tenant B affects no row'
);
select throws_ok(
  $$insert into public.tenant (name) values ('Direct insert')$$,
  '42501', null,
  'owner A cannot insert a tenant directly'
);
select is_empty(
  $$delete from public.tenant where id = '00000000-0000-0000-0000-00000000000a' returning id$$,
  'owner A cannot delete tenant A'
);

-- Staff A ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');

select is_empty(
  $$update public.tenant set name = 'Staff rename' where id = '00000000-0000-0000-0000-00000000000a'
    returning id$$,
  'staff A cannot update tenant A (owner only)'
);

-- Owner A again ------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select isnt_empty(
  $$update public.tenant set name = 'Tenant A renamed'
    where id = '00000000-0000-0000-0000-00000000000a' returning id$$,
  'owner A can update tenant A'
);
select throws_ok(
  $$update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null,
  'owner A cannot change tenant A''s plan'
);
select throws_ok(
  $$update public.tenant set stripe_account_id = 'acct_owner'
    where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null,
  'owner A cannot change tenant A''s Stripe account'
);

-- Service role (billing jobs) ----------------------------------------------------------------
select tests.clear_authentication();
set local role service_role;
select lives_ok(
  $$update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a'$$,
  'the service role can change the plan'
);
reset role;

-- Stranger and anon --------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.tenant$$, 'a user with no membership sees no tenant');

select tests.authenticate_as_anon();
select is_empty($$select id from public.tenant$$, 'anon sees no tenant');

-- True state, as postgres --------------------------------------------------------------------
select tests.clear_authentication();

select is(
  (select name from public.tenant where id = '00000000-0000-0000-0000-00000000000b'),
  'Tenant B',
  'tenant B name unchanged after owner A tried to update it'
);
select is(
  (select name from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'Tenant A renamed',
  'tenant A carries the owner rename, not the staff one'
);
select isnt_empty(
  $$select id from public.tenant where id = '00000000-0000-0000-0000-00000000000a'$$,
  'tenant A still exists after owner A tried to delete it'
);
select is(
  (select plan from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'pro',
  'tenant A carries the service role plan change'
);
select is(
  (select stripe_account_id from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  null,
  'tenant A Stripe account unchanged after owner A tried to set it'
);

select col_is_unique('public', 'tenant', array['stripe_account_id'], 'stripe_account_id is unique');
select throws_ok(
  $$update public.tenant set stripe_account_id = 'acct_shared'
    where id in ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b')$$,
  '23505', null,
  'two tenants cannot share one Stripe account'
);

select * from finish();
rollback;
