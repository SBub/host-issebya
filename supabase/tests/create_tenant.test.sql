-- public.create_tenant(name): creates a tenant and makes the caller its owner, atomically.
-- Only authenticated users with a sub claim may call it.
begin;
select plan(12);
select tests.seed_two_tenants();

-- A user with no membership creates a tenant -------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select lives_ok(
  $$select public.create_tenant('New tenant')$$,
  'an authenticated user can create a tenant'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.tenant where name = 'New tenant'),
  1,
  'the new tenant exists'
);
select results_eq(
  $$select m.user_id, m.role from public.tenant_member m
    join public.tenant t on t.id = m.tenant_id
    where t.name = 'New tenant'$$,
  $$values ('00000000-0000-0000-0000-0000000000c1'::uuid, 'owner'::text)$$,
  'the caller is the only member of the new tenant, as owner'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select results_eq(
  $$select name from public.tenant$$,
  array['New tenant'],
  'the creator can read the new tenant under RLS'
);
select is(
  (select count(*)::int from public.tenant_member),
  1,
  'the creator can read their membership under RLS'
);

-- Who may not call it ------------------------------------------------------------------------
select tests.authenticate_as_anon();
select throws_ok(
  $$select public.create_tenant('Anon tenant')$$,
  '42501', null,
  'anon cannot call create_tenant'
);

select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select set_config('role', 'authenticated', true);
select throws_ok(
  $$select public.create_tenant('Claimless tenant')$$,
  '42501', null,
  'an authenticated session without a sub claim cannot create a tenant'
);

-- Atomicity ----------------------------------------------------------------------------------
-- Guest X owns no tenant, so the blank name (not the one-owned-tenant rule) is what refuses it.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.create_tenant('  ')$$,
  '23514', null,
  'a blank name is refused'
);

select tests.clear_authentication();
select is(
  (select count(*)::int from public.tenant_member
    where user_id = '00000000-0000-0000-0000-0000000000d1'),
  0,
  'the refused call left no orphan membership'
);
-- Only the tenants made in this transaction (now() is its start time), so the demo seed and rows
-- left by the web integration test do not count.
select is(
  (select count(*)::int from public.tenant where created_at = now()),
  3,
  'only tenants A, B and the new tenant exist'
);

-- Definition ---------------------------------------------------------------------------------
select is_definer('public', 'create_tenant', array['text'], 'create_tenant is security definer');
select ok(
  (select 'search_path=""' = any (p.proconfig)
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'create_tenant'),
  'create_tenant runs with an empty search_path'
);

select * from finish();
rollback;
