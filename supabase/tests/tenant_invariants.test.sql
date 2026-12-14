-- Tenant core invariants (issue #6): tenant_id never changes after insert, for any role, and every
-- existing tenant keeps at least one owner. Owner A is made staff of tenant B as well (a login owns at
-- most one tenant, issue #19), so the member policies on property and property_unit allow each
-- cross-tenant move and only the immutability trigger can refuse it. For tenant_member the BEFORE
-- trigger fires before the policy WITH CHECK, so the trigger is still what refuses the move.
begin;
select plan(20);
select tests.seed_two_tenants();

-- Owner A is also staff of tenant B; owner B2 is a second owner of tenant B; an empty property of
-- tenant A (no units, so the composite foreign key from property_unit cannot be what refuses its
-- move).
select tests.create_user('00000000-0000-0000-0000-0000000000b2', 'owner-b2@test.local');
insert into public.tenant_member (tenant_id, user_id, role) values
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000a1', 'staff'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b2', 'owner');
insert into public.property (id, tenant_id, name, timezone) values
  ('00000000-0000-0000-0001-0000000000aa', '00000000-0000-0000-0000-00000000000a',
    'Empty property A', 'Europe/Lisbon');

-- Immutable tenant_id ------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select throws_ok(
  $$update public.property set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where id = '00000000-0000-0000-0001-0000000000aa'$$,
  '42501', 'tenant_id is immutable',
  'a member of both tenants cannot move a property between them'
);
select throws_ok(
  $$update public.property_unit
    set tenant_id = '00000000-0000-0000-0000-00000000000b',
        property_id = '00000000-0000-0000-0001-00000000000b'
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  '42501', 'tenant_id is immutable',
  'a member of both tenants cannot move a unit between them'
);
select throws_ok(
  $$update public.tenant_member set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and user_id = '00000000-0000-0000-0000-0000000000a2'$$,
  '42501', 'tenant_id is immutable',
  'a member of both tenants cannot move a membership between them'
);

select lives_ok(
  $$update public.property set name = 'Renamed empty property A'
    where id = '00000000-0000-0000-0001-0000000000aa'$$,
  'a property name can still be updated'
);
select lives_ok(
  $$update public.property_unit set name = 'Renamed unit A'
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  'a unit name can still be updated'
);
select lives_ok(
  $$update public.tenant_member set role = 'staff'
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and user_id = '00000000-0000-0000-0000-0000000000a2'$$,
  'a membership role can still be updated'
);

select tests.clear_authentication();
select throws_ok(
  $$update public.property set tenant_id = '00000000-0000-0000-0000-00000000000b'
    where id = '00000000-0000-0000-0001-0000000000aa'$$,
  '42501', 'tenant_id is immutable',
  'postgres cannot move a property between tenants either'
);
select is(
  (select array[
    (select tenant_id from public.property where id = '00000000-0000-0000-0001-0000000000aa'),
    (select tenant_id from public.property_unit where id = '00000000-0000-0000-0002-00000000000a'),
    (select tenant_id from public.tenant_member
      where user_id = '00000000-0000-0000-0000-0000000000a2')
  ]),
  array[
    '00000000-0000-0000-0000-00000000000a'::uuid,
    '00000000-0000-0000-0000-00000000000a'::uuid,
    '00000000-0000-0000-0000-00000000000a'::uuid
  ],
  'the property, the unit and the membership all still belong to tenant A'
);

-- At least one owner -------------------------------------------------------------------------
-- Tenant A: owner A is the only owner, staff A is staff.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');

select throws_ok(
  $$update public.tenant_member set role = 'staff'
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and user_id = '00000000-0000-0000-0000-0000000000a1'$$,
  '23514', 'a tenant must keep at least one owner',
  'the last owner cannot demote themselves'
);
select throws_ok(
  $$delete from public.tenant_member
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and user_id = '00000000-0000-0000-0000-0000000000a1'$$,
  '23514', 'a tenant must keep at least one owner',
  'the last owner cannot remove themselves'
);
select lives_ok(
  $$update public.tenant_member set role = 'owner'
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and user_id = '00000000-0000-0000-0000-0000000000a2'$$,
  'owner A can promote staff A to owner'
);
select throws_ok(
  $$update public.tenant_member set role = 'staff'
    where tenant_id = '00000000-0000-0000-0000-00000000000a'$$,
  '23514', 'a tenant must keep at least one owner',
  'one statement cannot demote every owner at once'
);
select lives_ok(
  $$update public.tenant_member set role = 'staff'
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and user_id = '00000000-0000-0000-0000-0000000000a1'$$,
  'owner A can step down while another owner remains'
);

select tests.clear_authentication();
select results_eq(
  $$select user_id from public.tenant_member
    where tenant_id = '00000000-0000-0000-0000-00000000000a' and role = 'owner'$$,
  array['00000000-0000-0000-0000-0000000000a2'::uuid],
  'tenant A has exactly one owner, the former staff A'
);

-- Tenant B: owner B and owner B2. The rule holds for postgres too.
select lives_ok(
  $$delete from public.tenant_member
    where tenant_id = '00000000-0000-0000-0000-00000000000b'
      and user_id = '00000000-0000-0000-0000-0000000000b2'$$,
  'removing one of two owners of tenant B works'
);
select throws_ok(
  $$delete from public.tenant_member
    where tenant_id = '00000000-0000-0000-0000-00000000000b'
      and user_id = '00000000-0000-0000-0000-0000000000b1'$$,
  '23514', 'a tenant must keep at least one owner',
  'postgres cannot remove the last owner of tenant B'
);
select is(
  (select count(*)::int from public.tenant_member
    where tenant_id = '00000000-0000-0000-0000-00000000000b' and role = 'owner'),
  1,
  'tenant B still has its owner'
);

-- Offboarding: deleting the tenant cascades to its last owner membership.
select lives_ok(
  $$delete from public.tenant where id = '00000000-0000-0000-0000-00000000000b'$$,
  'deleting a tenant still deletes its memberships, last owner included'
);
select is_empty(
  $$select user_id from public.tenant_member
    where tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  'tenant B has no membership left'
);
select is(
  (select count(*)::int from public.tenant where id = '00000000-0000-0000-0000-00000000000b'),
  0,
  'tenant B is gone'
);

select * from finish();
rollback;
