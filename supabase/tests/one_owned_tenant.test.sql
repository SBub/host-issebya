-- One owned tenant per login (issue #19, docs/design/multi-tenant.md section 9 "Hosts and
-- guests"): create_tenant refuses a second tenant, the partial UNIQUE on tenant_member (user_id)
-- where role = 'owner' backs it for every role, and staff memberships elsewhere stay allowed.
begin;
select plan(9);
select tests.seed_two_tenants();

-- create_tenant ------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.create_tenant('Second')$$,
  '23505', 'this login already owns a tenant',
  'owner A cannot create a second tenant'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.tenant where name = 'Second'),
  0,
  'the refused call left no tenant behind'
);
select is(
  (select count(*)::int from public.tenant_member
    where user_id = '00000000-0000-0000-0000-0000000000a1' and role = 'owner'),
  1,
  'owner A still owns exactly one tenant'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select lives_ok(
  $$select public.create_tenant('Staff A tenant')$$,
  'staff A, who owns no tenant, can create one'
);

-- Memberships in another tenant --------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select lives_ok(
  $$insert into public.tenant_member (tenant_id, user_id, role) values
    ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000a1', 'staff')$$,
  'owner A can be staff of tenant B'
);
select throws_ok(
  $$update public.tenant_member set role = 'owner'
    where tenant_id = '00000000-0000-0000-0000-00000000000b'
      and user_id = '00000000-0000-0000-0000-0000000000a1'$$,
  '23505', null,
  'owner B cannot promote owner A to a second owned tenant'
);

-- The index holds for postgres too -----------------------------------------------------------
select tests.clear_authentication();
select throws_ok(
  $$insert into public.tenant_member (tenant_id, user_id, role) values
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000b1', 'owner')$$,
  '23505', null,
  'postgres cannot make owner B the owner of a second tenant'
);
select has_index(
  'public', 'tenant_member', 'tenant_member_one_owned_tenant_per_user_key', array['user_id'],
  'tenant_member has the one-owned-tenant index on user_id'
);
select index_is_unique(
  'public', 'tenant_member', 'tenant_member_one_owned_tenant_per_user_key',
  'the one-owned-tenant index is unique'
);

select * from finish();
rollback;
