-- Tenant isolation for public.tenant_member: members read their tenants' memberships, only
-- owners insert, update or delete them, and never in another tenant.
begin;
select plan(19);
select tests.seed_two_tenants();

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select user_id from public.tenant_member order by user_id$$,
  array['00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000a2'::uuid],
  'owner A sees the two memberships of tenant A and none of tenant B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select user_id from public.tenant_member order by user_id$$,
  array['00000000-0000-0000-0000-0000000000a1'::uuid, '00000000-0000-0000-0000-0000000000a2'::uuid],
  'staff A sees the two memberships of tenant A and none of tenant B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select results_eq(
  $$select user_id from public.tenant_member$$,
  array['00000000-0000-0000-0000-0000000000b1'::uuid],
  'owner B sees only the membership of tenant B'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select user_id from public.tenant_member$$, 'a stranger sees no membership');

select tests.authenticate_as_anon();
select is_empty($$select user_id from public.tenant_member$$, 'anon sees no membership');

-- Staff cannot change memberships ------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select throws_ok(
  $$insert into public.tenant_member (tenant_id, user_id, role) values
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 'staff')$$,
  '42501', null,
  'staff A cannot add a member to tenant A'
);
select is_empty(
  $$update public.tenant_member set role = 'staff'
    where user_id = '00000000-0000-0000-0000-0000000000a1' returning user_id$$,
  'staff A cannot demote owner A'
);
select is_empty(
  $$delete from public.tenant_member
    where user_id = '00000000-0000-0000-0000-0000000000a1' returning user_id$$,
  'staff A cannot remove owner A'
);

-- Owner A, across tenants and within its own -------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$insert into public.tenant_member (tenant_id, user_id, role) values
    ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000c1', 'staff')$$,
  '42501', null,
  'owner A cannot add a member to tenant B'
);
select throws_ok(
  $$update public.tenant_member set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and user_id = '00000000-0000-0000-0000-0000000000a2'$$,
  '42501', null,
  'owner A cannot move a tenant A membership into tenant B'
);
select is_empty(
  $$update public.tenant_member set role = 'staff'
    where tenant_id = '00000000-0000-0000-0000-00000000000b' returning user_id$$,
  'owner A updating the memberships of tenant B affects no row'
);
select is_empty(
  $$delete from public.tenant_member
    where tenant_id = '00000000-0000-0000-0000-00000000000b' returning user_id$$,
  'owner A deleting the memberships of tenant B affects no row'
);
select lives_ok(
  $$insert into public.tenant_member (tenant_id, user_id, role) values
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 'staff')$$,
  'owner A can add the stranger to tenant A as staff'
);

-- True state, as postgres --------------------------------------------------------------------
select tests.clear_authentication();

select is(
  (select role from public.tenant_member
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and user_id = '00000000-0000-0000-0000-0000000000a1'),
  'owner',
  'owner A is still an owner of tenant A'
);
select is(
  (select role from public.tenant_member
    where tenant_id = '00000000-0000-0000-0000-00000000000b'
      and user_id = '00000000-0000-0000-0000-0000000000b1'),
  'owner',
  'owner B is still an owner of tenant B'
);
select is(
  (select count(*)::int from public.tenant_member
    where tenant_id = '00000000-0000-0000-0000-00000000000a'),
  3,
  'tenant A has owner A, staff A and the new staff member'
);

-- Constraints --------------------------------------------------------------------------------
select throws_ok(
  $$insert into public.tenant_member (tenant_id, user_id, role) values
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'staff')$$,
  '23505', null,
  'a user cannot be a member of the same tenant twice'
);
select throws_ok(
  $$insert into public.tenant_member (tenant_id, user_id, role) values
    ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000c1', 'admin')$$,
  '23514', null,
  'role must be owner or staff'
);
select has_index(
  'public', 'tenant_member', 'tenant_member_user_id_idx', array['user_id'],
  'tenant_member (user_id) is indexed for the policy subquery'
);

select * from finish();
rollback;
