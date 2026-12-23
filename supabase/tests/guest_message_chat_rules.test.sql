-- A guest message insert re-checks chat availability and membership; reads are unaffected (issue
-- #24, docs/design/multi-tenant.md section 9 "Hosts and guests" and D8). Chat off on the unit, a
-- deleted unit, a conversation without a unit and a new membership of the conversation's tenant each
-- refuse the insert, while the guest still reads the thread. A free plan accepts it (issue #267).
begin;
select plan(10);
select tests.seed_two_tenants();

-- Chat is available on unit A and unit B.
update public.tenant set plan = 'pro';
update public.property_unit set chat_enabled = true;

-- 1. Chat available ------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select lives_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'chat on', gen_random_uuid())$$,
  'guest X posts into their own conversation while chat is available'
);

-- 2. Chat off on the unit ------------------------------------------------------------------------
select tests.clear_authentication();
update public.property_unit set chat_enabled = false
  where id = '00000000-0000-0000-0002-00000000000a';

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'chat off', gen_random_uuid())$$,
  '42501', null,
  'chat off on the unit refuses the guest insert'
);
select is(
  (select count(*) from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a'),
  3::bigint,
  'guest X still reads the thread with chat off'
);

-- 3. Free plan -----------------------------------------------------------------------------------
select tests.clear_authentication();
update public.property_unit set chat_enabled = true
  where id = '00000000-0000-0000-0002-00000000000a';
update public.tenant set plan = 'free' where id = '00000000-0000-0000-0000-00000000000a';

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select results_eq(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'free plan', gen_random_uuid()) returning to_host$$,
  array[true],
  'a free plan accepts the guest insert and sends it to the host'
);

-- 4. Chat available again ------------------------------------------------------------------------
select tests.clear_authentication();
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select lives_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'chat on again', gen_random_uuid())$$,
  'chat available again: guest X posts'
);

-- 5. Guest X becomes staff of tenant A -----------------------------------------------------------
select tests.clear_authentication();
insert into public.tenant_member (tenant_id, user_id, role)
  values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000d1', 'staff');

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'now staff', gen_random_uuid())$$,
  '42501', null,
  'guest X, now staff of tenant A, cannot post into their old thread'
);

select tests.clear_authentication();
delete from public.tenant_member where user_id = '00000000-0000-0000-0000-0000000000d1';

-- 6. The unit is deleted (the conversation keeps property_unit_id null) --------------------------
delete from public.property_unit where id = '00000000-0000-0000-0002-00000000000a';

select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'unit deleted', gen_random_uuid())$$,
  '42501', null,
  'a conversation whose unit was deleted takes no new guest message'
);
select is(
  (select count(*) from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a'),
  5::bigint,
  'guest X still reads the thread after the unit is deleted'
);

-- 7. A conversation without a unit ---------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0004-00000000000b',
      'guest', 'no unit', gen_random_uuid())$$,
  '42501', null,
  'a conversation without a unit takes no guest message even when the tenant has chat'
);

-- Every refused insert left no row ---------------------------------------------------------------
select tests.clear_authentication();
select is(
  (select count(*) from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a' and role = 'guest'),
  4::bigint,
  'conversation A holds the seeded guest message plus the three accepted inserts'
);

select * from finish();
rollback;
