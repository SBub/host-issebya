-- Chat opt-in per unit (issue #19, docs/design/multi-tenant.md section 9 "Hosts and guests", D8):
-- public.unit_chat_available and get_public_unit.chat_available are true for a unit with
-- chat_enabled, on every plan (issue #267); owners and staff toggle the flag, never
-- the plan; ensure_conversation and a direct guest insert refuse a unit without chat.
begin;
select plan(28);
select tests.seed_two_tenants();

-- Unit A2 (second unit of tenant A, chat off by default) and a guest row for the stranger.
insert into public.property_unit (
  id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency,
  ical_export_token
) values (
  '00000000-0000-0000-0002-0000000000aa', '00000000-0000-0000-0000-00000000000a',
  '00000000-0000-0000-0001-00000000000a', 'room', 'Unit A2', 2, 9000, 'EUR', 'token-unit-a2'
);
insert into public.guest (id, user_id, name) values (
  '00000000-0000-0000-0003-0000000000c1', '00000000-0000-0000-0000-0000000000c1', 'Stranger'
);

-- Column -------------------------------------------------------------------------------------
select col_not_null('public', 'property_unit', 'chat_enabled', 'chat_enabled is not null');
select col_default_is(
  'public', 'property_unit', 'chat_enabled', 'false', 'chat_enabled defaults to false'
);

-- Truth table on unit A ----------------------------------------------------------------------
-- free plan, chat off
select tests.authenticate_as_anon();
select is(
  public.unit_chat_available('00000000-0000-0000-0002-00000000000a'),
  false,
  'free plan, chat off: not available (anon may ask)'
);

-- free plan, chat on
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select lives_ok(
  $$update public.property_unit set chat_enabled = true
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  'owner A turns chat on for unit A'
);
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  public.unit_chat_available('00000000-0000-0000-0002-00000000000a'),
  true,
  'free plan, chat on: available (a guest may ask)'
);
select is(
  (select chat_available from public.get_public_unit('00000000-0000-0000-0002-00000000000a')),
  true,
  'get_public_unit agrees: free plan, chat on'
);

-- Billing is not the owner's to change.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a'$$,
  '42501', null,
  'owner A cannot change the plan'
);

-- Tenant A on free, unit A chat on: ensure_conversation opens a thread. It is removed again for the
-- direct insert below.
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select lives_ok(
  $$select public.ensure_conversation('00000000-0000-0000-0002-00000000000a')$$,
  'a free plan opens a conversation when chat is on'
);

-- pro plan, chat on
select tests.clear_authentication();
delete from public.conversation where guest_id = '00000000-0000-0000-0003-0000000000c1';
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';
select tests.authenticate_as_anon();
select is(
  public.unit_chat_available('00000000-0000-0000-0002-00000000000a'),
  true,
  'pro plan, chat on: available'
);
select is(
  (select chat_available from public.get_public_unit('00000000-0000-0000-0002-00000000000a')),
  true,
  'get_public_unit agrees: pro plan, chat on'
);

-- pro plan, chat off (unit A2)
select is(
  public.unit_chat_available('00000000-0000-0000-0002-0000000000aa'),
  false,
  'pro plan, chat off: not available'
);
select is(
  (select chat_available from public.get_public_unit('00000000-0000-0000-0002-0000000000aa')),
  false,
  'get_public_unit agrees: pro plan, chat off'
);
select is(
  public.unit_chat_available('00000000-0000-0000-0002-0000000000ff'),
  false,
  'an unknown unit is not available'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select throws_ok(
  $$select public.ensure_conversation('00000000-0000-0000-0002-0000000000aa')$$,
  '42501', 'chat is not available for this unit',
  'a unit with chat off refuses a conversation on a pro plan'
);
select tests.clear_authentication();
select is(
  (select count(*)::int from public.conversation
    where guest_id = '00000000-0000-0000-0003-0000000000c1'),
  0,
  'the refused calls added no conversation'
);

-- Direct inserts cannot bypass the check -----------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000c1');
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
      '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-0000000000aa')$$,
  '42501', null,
  'a guest cannot insert a conversation about a unit with chat off'
);
select throws_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
      '00000000-0000-0000-0001-00000000000a')$$,
  '42501', null,
  'a guest cannot insert a conversation without a unit'
);
select lives_ok(
  $$insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000c1',
      '00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0002-00000000000a')$$,
  'a guest can insert a conversation about a unit with chat available'
);

-- Who toggles chat_enabled -------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a2');
select lives_ok(
  $$update public.property_unit set chat_enabled = true
    where id = '00000000-0000-0000-0002-0000000000aa'$$,
  'staff A turns chat on for unit A2'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000b1');
select is_empty(
  $$update public.property_unit set chat_enabled = false
    where id = '00000000-0000-0000-0002-00000000000a' returning id$$,
  'owner B changing unit A affects no row'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is_empty(
  $$update public.property_unit set chat_enabled = false
    where id = '00000000-0000-0000-0002-00000000000a' returning id$$,
  'guest X changing unit A affects no row'
);

select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select lives_ok(
  $$update public.property_unit set chat_enabled = false
    where id = '00000000-0000-0000-0002-00000000000a'$$,
  'owner A turns chat off for unit A'
);

select tests.clear_authentication();
select results_eq(
  $$select id, chat_enabled from public.property_unit
    where tenant_id = '00000000-0000-0000-0000-00000000000a' order by id$$,
  $$values ('00000000-0000-0000-0002-00000000000a'::uuid, false),
    ('00000000-0000-0000-0002-0000000000aa'::uuid, true)$$,
  'unit A is off (owner A), unit A2 is on (staff A); owner B and guest X changed nothing'
);
select is(
  (select plan from public.tenant where id = '00000000-0000-0000-0000-00000000000a'),
  'pro',
  'tenant A plan is unchanged by members'
);

-- pro plan, chat off (unit A) after the toggle
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  public.unit_chat_available('00000000-0000-0000-0002-00000000000a'),
  false,
  'pro plan, chat turned off again: not available'
);
select is(
  (select chat_available from public.get_public_unit('00000000-0000-0000-0002-00000000000a')),
  false,
  'get_public_unit agrees: pro plan, chat turned off'
);

-- Definition ---------------------------------------------------------------------------------
select tests.clear_authentication();
select ok(
  has_function_privilege('anon', 'public.unit_chat_available(uuid)', 'execute'),
  'anon may execute unit_chat_available'
);
select ok(
  (select prosecdef and 'search_path=""' = any (proconfig) from pg_catalog.pg_proc
    where oid = 'public.unit_chat_available(uuid)'::regprocedure),
  'unit_chat_available is security definer with an empty search_path'
);

select * from finish();
rollback;
