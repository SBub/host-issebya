-- public.get_public_unit: the public read path of a unit page returns ids, names and whether chat
-- is available only, to anon and to any logged-in user, and opens no table.
begin;
select plan(12);
select tests.seed_two_tenants();

select tests.authenticate_as_anon();
select results_eq(
  $$select * from public.get_public_unit('00000000-0000-0000-0002-00000000000a')$$,
  $$values ('00000000-0000-0000-0002-00000000000a'::uuid, 'Unit A'::text,
    '00000000-0000-0000-0001-00000000000a'::uuid, 'Property A'::text, false)$$,
  'anon reads the ids and names of unit A, chat not available, and nothing else'
);
select is_empty(
  $$select * from public.get_public_unit('00000000-0000-0000-0002-0000000000ff')$$,
  'an unknown unit id returns no row'
);
select is_empty($$select id from public.property$$, 'anon still reads no property');
select is_empty($$select id from public.property_unit$$, 'anon still reads no property_unit');
select is_empty($$select id from public.tenant$$, 'anon still reads no tenant');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  $$select * from public.get_public_unit('00000000-0000-0000-0002-00000000000b')$$,
  $$values ('00000000-0000-0000-0002-00000000000b'::uuid, 'Unit B'::text,
    '00000000-0000-0000-0001-00000000000b'::uuid, 'Property B'::text, false)$$,
  'a logged-in guest reads the same single row'
);

select tests.clear_authentication();
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000b';
update public.property_unit set chat_enabled = true
  where id = '00000000-0000-0000-0002-00000000000b';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (select chat_available from public.get_public_unit('00000000-0000-0000-0002-00000000000b')),
  true,
  'chat_available is true for an enabled unit of a paid plan'
);
select is_empty(
  $$select id from public.property_unit$$,
  'a logged-in guest still reads no property_unit directly'
);

select tests.clear_authentication();
select is(
  (select proargnames from pg_catalog.pg_proc where oid = 'public.get_public_unit(uuid)'::regprocedure),
  array['unit_id', 'id', 'name', 'property_id', 'property_name', 'chat_available'],
  'the output columns are exactly id, name, property_id, property_name, chat_available'
);
select is(
  (select proargmodes::text[] from pg_catalog.pg_proc where oid = 'public.get_public_unit(uuid)'::regprocedure),
  array['i', 't', 't', 't', 't', 't'],
  'one input argument and five table columns'
);
select ok(
  (select prosecdef from pg_catalog.pg_proc where oid = 'public.get_public_unit(uuid)'::regprocedure),
  'get_public_unit is security definer'
);
select ok(
  (select 'search_path=""' = any(proconfig) from pg_catalog.pg_proc
    where oid = 'public.get_public_unit(uuid)'::regprocedure),
  'get_public_unit pins an empty search_path'
);

select * from finish();
rollback;
