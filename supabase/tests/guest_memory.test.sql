-- Isolation for public.guest_memory: kept per tenant, written by the agent of that tenant, read by
-- its members, deleted by its owners, never visible to guests.
begin;
select plan(20);
select tests.seed_two_tenants();

-- Guest Y also talks to tenant A, with an old updated_at to see it advance (now() is constant
-- inside one transaction).
insert into public.conversation (id, tenant_id, guest_id, property_id) values (
  '00000000-0000-0000-0004-0000000000ab', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0003-0000000000d2', '00000000-0000-0000-0001-00000000000a'
);
update public.guest_memory set updated_at = '2000-01-01 00:00:00+00'
where tenant_id = '00000000-0000-0000-0000-00000000000a';

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select tenant_id, guest_id from public.guest_memory$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, '00000000-0000-0000-0003-0000000000d1'::uuid)$$,
  'owner A reads only the memory of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select tenant_id, guest_id from public.guest_memory$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, '00000000-0000-0000-0003-0000000000d1'::uuid)$$,
  'staff A reads only the memory of tenant A'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select tenant_id, guest_id from public.guest_memory$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, '00000000-0000-0000-0003-0000000000d1'::uuid)$$,
  'agent A reads only the memory of tenant A'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty($$select guest_id from public.guest_memory$$, 'guest X reads no memory, not even their own');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select is_empty($$select guest_id from public.guest_memory$$, 'guest Y reads no memory, not even their own');

select tests.authenticate_as_anon();
select is_empty($$select guest_id from public.guest_memory$$, 'anon reads no memory');

-- Agent writes -------------------------------------------------------------------------------
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-0000000000ab'
);
select lives_ok(
  $$insert into public.guest_memory (tenant_id, guest_id, preferences_summary)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000d2', 'Late arrival')$$,
  'agent A inserts memory for guest Y in tenant A'
);
select throws_ok(
  $$insert into public.guest_memory (tenant_id, guest_id)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0003-0000000000d1')$$,
  '42501', null,
  'agent A cannot insert memory into tenant B'
);
select is_empty(
  $$update public.guest_memory set preferences_summary = 'Hacked'
    where tenant_id = '00000000-0000-0000-0000-00000000000b' returning guest_id$$,
  'agent A updating memory of tenant B affects no row'
);
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select isnt_empty(
  $$update public.guest_memory set preferences_summary = 'Likes tea'
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and guest_id = '00000000-0000-0000-0003-0000000000d1' returning guest_id$$,
  'agent A updates the memory of guest X in tenant A'
);
select throws_ok(
  $$update public.guest_memory set guest_id = '00000000-0000-0000-0003-0000000000d2'
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and guest_id = '00000000-0000-0000-0003-0000000000d1'$$,
  '42501', null,
  'agent A cannot re-point memory to another guest (column privilege)'
);

-- Guest X never talked to tenant B: its agent writes no memory about them.
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);
select throws_ok(
  $$insert into public.guest_memory (tenant_id, guest_id, preferences_summary)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0003-0000000000d1', 'Spy')$$,
  '42501', null,
  'agent B cannot insert memory for a guest with no conversation in tenant B'
);
-- A row the service role wrote: the agent still cannot touch it.
select tests.clear_authentication();
insert into public.guest_memory (tenant_id, guest_id, preferences_summary)
values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0003-0000000000d1', 'Planted');
select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);
select is_empty(
  $$update public.guest_memory set preferences_summary = 'Spy'
    where tenant_id = '00000000-0000-0000-0000-00000000000b'
      and guest_id = '00000000-0000-0000-0003-0000000000d1' returning guest_id$$,
  'agent B updating memory of a guest with no conversation in tenant B affects no row'
);

select tests.clear_authentication();
select ok(
  (select updated_at > '2000-01-01 00:00:00+00' and preferences_summary = 'Likes tea'
    from public.guest_memory
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and guest_id = '00000000-0000-0000-0003-0000000000d1'),
  'the agent update is stored and updated_at advances'
);
select is(
  (select preferences_summary from public.guest_memory
    where tenant_id = '00000000-0000-0000-0000-00000000000b'
      and guest_id = '00000000-0000-0000-0003-0000000000d2'),
  'Guest Y travels with a dog.',
  'the memory of tenant B is unchanged'
);

-- Deletes ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select is_empty(
  $$delete from public.guest_memory
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and guest_id = '00000000-0000-0000-0003-0000000000d1' returning guest_id$$,
  'staff A cannot delete memory (owner only)'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select isnt_empty(
  $$delete from public.guest_memory
    where tenant_id = '00000000-0000-0000-0000-00000000000a'
      and guest_id = '00000000-0000-0000-0003-0000000000d1' returning guest_id$$,
  'owner A deletes the memory of guest X in tenant A'
);

-- Constraints, as postgres -------------------------------------------------------------------
select tests.clear_authentication();
select throws_ok(
  $$insert into public.guest_memory (tenant_id, guest_id)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0003-0000000000d2')$$,
  '23505', null,
  'one memory row per tenant and guest'
);
select throws_ok(
  $$update public.guest_memory set tenant_id = '00000000-0000-0000-0000-00000000000a'
    where tenant_id = '00000000-0000-0000-0000-00000000000b'$$,
  '42501', 'tenant_id is immutable',
  'tenant_id of guest memory is immutable'
);
select col_is_pk(
  'public', 'guest_memory', array['tenant_id', 'guest_id'],
  'guest_memory primary key is (tenant_id, guest_id)'
);

select * from finish();
rollback;
