-- public.ensure_guest: one guest row per login however often it is called, an existing name is
-- kept, and neither anon nor an agent token can create a guest.
begin;
select plan(10);
select tests.seed_two_tenants();

create temporary table ids (label text primary key, id uuid) on commit drop;
grant all on ids to anon, authenticated;

-- The stranger has no guest row yet --------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
insert into ids select 'first', (public.ensure_guest('Stranger')).id;
insert into ids select 'second', (public.ensure_guest('Stranger')).id;

select tests.clear_authentication();
select is(
  (select count(*)::int from public.guest where user_id = '00000000-0000-0000-0000-0000000000c1'),
  1,
  'two calls create exactly one guest row'
);
select is(
  (select id from ids where label = 'first'),
  (select id from ids where label = 'second'),
  'both calls return the same guest id'
);
select is(
  (select name from public.guest where user_id = '00000000-0000-0000-0000-0000000000c1'),
  'Stranger',
  'the new guest row carries the given name'
);

-- Guest X already exists ---------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (public.ensure_guest('Other name')).id,
  '00000000-0000-0000-0003-0000000000d1'::uuid,
  'guest X gets their existing guest row back'
);
select tests.clear_authentication();
select is(
  (select name from public.guest where id = '00000000-0000-0000-0003-0000000000d1'),
  'Guest X',
  'an existing name is never overwritten'
);

-- No argument ----------------------------------------------------------------------------------
select tests.create_user('00000000-0000-0000-0000-0000000000e1', 'fresh@test.local');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000e1');
select ok(
  (select g.id is not null and g.name is null from public.ensure_guest() g),
  'ensure_guest() without a name creates a guest with a null name'
);

-- Refusals -------------------------------------------------------------------------------------
select tests.authenticate_as_anon();
select throws_ok(
  $$select public.ensure_guest(null)$$,
  '42501', null,
  'anon cannot call ensure_guest'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$select public.ensure_guest(null)$$,
  '42501', 'ensure_guest requires a logged-in user',
  'an agent token (no sub) cannot create a guest'
);

select tests.clear_authentication();
select ok(
  not has_function_privilege('anon', 'public.ensure_guest(text)', 'execute'),
  'anon has no execute privilege on ensure_guest'
);
select col_is_unique('public', 'guest', array['user_id'], 'guest.user_id is unique');

select * from finish();
rollback;
