-- Isolation for public.guest: a guest reads, creates and renames only their own profile; members
-- and agent runs read only the guests that have a conversation in their tenant.
begin;
select plan(17);
select tests.seed_two_tenants();

-- Reads --------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  $$select id from public.guest$$,
  array['00000000-0000-0000-0003-0000000000d1'::uuid],
  'guest X sees only their own guest row'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select results_eq(
  $$select id from public.guest$$,
  array['00000000-0000-0000-0003-0000000000d2'::uuid],
  'guest Y sees only their own guest row'
);

select tests.authenticate_as_anon();
select is_empty($$select id from public.guest$$, 'anon sees no guest');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select is_empty($$select id from public.guest$$, 'a stranger sees no guest');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select results_eq(
  $$select id from public.guest$$,
  array['00000000-0000-0000-0003-0000000000d1'::uuid],
  'owner A sees guest X (conversation in A) and not guest Y'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select results_eq(
  $$select id from public.guest$$,
  array['00000000-0000-0000-0003-0000000000d1'::uuid],
  'staff A sees guest X and not guest Y'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select results_eq(
  $$select id from public.guest$$,
  array['00000000-0000-0000-0003-0000000000d2'::uuid],
  'owner B sees guest Y only'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a'
);
select results_eq(
  $$select id from public.guest$$,
  array['00000000-0000-0000-0003-0000000000d1'::uuid],
  'agent A sees guest X only'
);

select tests.authenticate_as_agent(
  '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b'
);
select results_eq(
  $$select id from public.guest$$,
  array['00000000-0000-0000-0003-0000000000d2'::uuid],
  'agent B sees guest Y only'
);

-- Inserts ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select lives_ok(
  $$insert into public.guest (user_id) values ('00000000-0000-0000-0000-0000000000c1')$$,
  'a logged-in user with no guest row creates their own'
);
select throws_ok(
  $$insert into public.guest (user_id) values ('00000000-0000-0000-0000-0000000000a1')$$,
  '42501', null,
  'a user cannot create a guest row for another user'
);

-- Updates ------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select isnt_empty(
  $$update public.guest set name = 'Xavier'
    where id = '00000000-0000-0000-0003-0000000000d1' returning id$$,
  'guest X renames their own row'
);
select is_empty(
  $$update public.guest set name = 'Hacked'
    where id = '00000000-0000-0000-0003-0000000000d2' returning id$$,
  'guest X updating guest Y affects no row'
);
select throws_ok(
  $$update public.guest set user_id = '00000000-0000-0000-0000-0000000000c1'
    where id = '00000000-0000-0000-0003-0000000000d1'$$,
  '42501', null,
  'guest X cannot re-point their row to another login (column privilege)'
);

select tests.clear_authentication();
select is(
  (select name from public.guest where id = '00000000-0000-0000-0003-0000000000d2'),
  'Guest Y',
  'guest Y unchanged after guest X tried to update it'
);

-- Constraints, as postgres -------------------------------------------------------------------
select throws_ok(
  $$insert into public.guest (user_id) values ('00000000-0000-0000-0000-0000000000d1')$$,
  '23505', null,
  'a login has at most one guest row'
);
select throws_ok(
  $$update public.guest set name = '   ' where id = '00000000-0000-0000-0003-0000000000d1'$$,
  '23514', null,
  'a blank name is refused'
);

select * from finish();
rollback;
