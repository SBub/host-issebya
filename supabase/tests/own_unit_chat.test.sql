-- Hosts cannot chat on their own units (issue #22, docs/design/multi-tenant.md section 9 "Hosts
-- and guests"): an owner or staff member of a tenant is refused a guest conversation on that
-- tenant's units, through ensure_conversation and through a direct insert, and still chats on
-- another tenant's units.
begin;
select plan(11);
select tests.seed_two_tenants();

-- Chat is available on unit A and unit B, so only membership decides.
update public.tenant set plan = 'pro';
update public.property_unit set chat_enabled = true;

create temporary table ids (label text primary key, id uuid) on commit drop;
grant all on ids to anon, authenticated;

-- Owner A --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
insert into ids select 'guest_owner_a', (public.ensure_guest(null)).id;

select throws_ok(
  $$select public.ensure_conversation('00000000-0000-0000-0002-00000000000a')$$,
  '42501', 'a host cannot chat on their own property',
  'owner A cannot open a conversation on their own unit'
);
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
    values ('00000000-0000-0000-0000-00000000000a', (select id from ids where label = 'guest_owner_a'),
      '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000a')$$,
  '42501', null,
  'owner A cannot insert a guest conversation on their own unit'
);
select is(
  (public.ensure_conversation('00000000-0000-0000-0002-00000000000b')).tenant_id,
  '00000000-0000-0000-0000-00000000000b'::uuid,
  'owner A opens a conversation on tenant B''s unit'
);

-- Staff A --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
insert into ids select 'guest_staff_a', (public.ensure_guest(null)).id;

select throws_ok(
  $$select public.ensure_conversation('00000000-0000-0000-0002-00000000000a')$$,
  '42501', 'a host cannot chat on their own property',
  'staff A cannot open a conversation on their own tenant''s unit'
);
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
    values ('00000000-0000-0000-0000-00000000000a', (select id from ids where label = 'guest_staff_a'),
      '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000a')$$,
  '42501', null,
  'staff A cannot insert a guest conversation on their own tenant''s unit'
);
select lives_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
    values ('00000000-0000-0000-0000-00000000000b', (select id from ids where label = 'guest_staff_a'),
      '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b')$$,
  'staff A inserts a guest conversation on tenant B''s unit'
);

-- Owner B on their own unit ----------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select public.ensure_guest(null);
select throws_ok(
  $$select public.ensure_conversation('00000000-0000-0000-0002-00000000000b')$$,
  '42501', 'a host cannot chat on their own property',
  'owner B cannot open a conversation on their own unit'
);
select lives_ok(
  $$select public.ensure_conversation('00000000-0000-0000-0002-00000000000a')$$,
  'owner B opens a conversation on tenant A''s unit'
);

-- True state -----------------------------------------------------------------------------------
select tests.clear_authentication();
select is(
  (select count(*)::int from public.conversation
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and guest_id in (select id from ids where label in ('guest_owner_a', 'guest_staff_a'))),
  0,
  'owner A and staff A have no conversation on tenant A'
);
select is(
  (select count(*)::int from public.conversation
    where tenant_id = '00000000-0000-0000-0000-00000000000b'
      and guest_id in (select id from ids where label in ('guest_owner_a', 'guest_staff_a'))),
  2,
  'owner A and staff A each have one conversation on tenant B'
);
select is(
  (select count(*)::int from public.conversation c
    join public.guest g on g.id = c.guest_id
    where c.tenant_id = '00000000-0000-0000-0000-00000000000b'
      and g.user_id = '00000000-0000-0000-0000-0000000000b1'),
  0,
  'owner B has no conversation on tenant B'
);

select * from finish();
rollback;
