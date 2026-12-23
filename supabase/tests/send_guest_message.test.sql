-- public.send_guest_message saves a guest message once per (conversation_id, client_message_id)
-- and returns the stored row; tenant_id comes from the conversation; RLS message_insert_guest
-- decides (another guest, chat off, membership); a free plan sends it to the host; public.message is in the
-- supabase_realtime publication and public.message_turn is not (issue #28, D3).
begin;
select plan(26);
select tests.seed_two_tenants();

-- Chat is available on every unit.
update public.tenant set plan = 'pro';
update public.property_unit set chat_enabled = true;

create temporary table ids (label text primary key, id uuid) on commit drop;
grant all on ids to anon, authenticated;

-- Function shape ---------------------------------------------------------------------------------
select ok(
  (select not prosecdef and 'search_path=""' = any (proconfig) from pg_catalog.pg_proc
    where oid = 'public.send_guest_message(uuid, uuid, text)'::regprocedure),
  'send_guest_message is security invoker with an empty search_path'
);
select ok(
  not has_function_privilege('anon', 'public.send_guest_message(uuid, uuid, text)', 'execute'),
  'anon has no execute privilege on send_guest_message'
);
select ok(
  has_function_privilege('authenticated', 'public.send_guest_message(uuid, uuid, text)', 'execute'),
  'authenticated may execute send_guest_message'
);

-- Publication ------------------------------------------------------------------------------------
select ok(
  exists (select 1 from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'message'),
  'public.message is in the supabase_realtime publication'
);
select ok(
  not exists (select 1 from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'message_turn'),
  'public.message_turn is not in the supabase_realtime publication'
);

-- Idempotency as guest X -------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
insert into ids select 'first', (public.send_guest_message(
  '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0008-000000000001', 'Hi there')).id;
insert into ids select 'retry', (public.send_guest_message(
  '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0008-000000000001', 'Hi there')).id;

select is(
  (select id from ids where label = 'first'),
  (select id from ids where label = 'retry'),
  'a retry with the same client id returns the same message'
);
select is(
  (select count(*)::int from public.message
    where client_message_id = '00000000-0000-0000-0008-000000000001'),
  1,
  'the same client id twice stores one message'
);
select results_eq(
  $$select tenant_id, role, content from public.message
    where id = (select id from ids where label = 'first')$$,
  $$values ('00000000-0000-0000-0000-00000000000a'::uuid, 'guest'::text, 'Hi there'::text)$$,
  'tenant_id comes from the conversation and the role is guest'
);

-- A plain insert with ON CONFLICT DO NOTHING twice leaves one row; without it the UNIQUE throws.
insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
  values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    'guest', 'plain', '00000000-0000-0000-0008-000000000002')
  on conflict (conversation_id, client_message_id) do nothing;
insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
  values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
    'guest', 'plain', '00000000-0000-0000-0008-000000000002')
  on conflict (conversation_id, client_message_id) do nothing;
select is(
  (select count(*)::int from public.message
    where client_message_id = '00000000-0000-0000-0008-000000000002'),
  1,
  'inserting twice with ON CONFLICT DO NOTHING gives one row'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'plain', '00000000-0000-0000-0008-000000000002')$$,
  '23505', null,
  'a plain insert of the same pair hits the UNIQUE'
);

insert into ids select 'second', (public.send_guest_message(
  '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0008-000000000003', 'Second')).id;
select isnt(
  (select id from ids where label = 'first'),
  (select id from ids where label = 'second'),
  'two client ids give two messages'
);

-- Guest Y ----------------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d2');
select throws_ok(
  $$select public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-0000000000d2', 'not mine')$$,
  '42501', 'conversation not found',
  'guest Y cannot send into guest X''s conversation'
);
select throws_ok(
  $$insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
    values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0004-00000000000a',
      'guest', 'not mine', gen_random_uuid())$$,
  '42501', null,
  'guest Y cannot insert into guest X''s conversation directly'
);
select is(
  (select count(*)::int from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a'),
  0,
  'guest Y reads no message of guest X''s conversation'
);
select throws_ok(
  $$select public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000000001', 'replay')$$,
  '42501', 'conversation not found',
  'guest Y replaying guest X''s client id gets nothing of guest X''s'
);

-- Chat off on unit A -----------------------------------------------------------------------------
select tests.clear_authentication();
update public.property_unit set chat_enabled = false
  where id = '00000000-0000-0000-0002-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000000004', 'chat off')$$,
  '42501', null,
  'chat off refuses a new message'
);
select is(
  (public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000000001', 'Hi there')).id,
  (select id from ids where label = 'first'),
  'chat off still returns an already stored message on retry'
);
select tests.clear_authentication();
update public.property_unit set chat_enabled = true
  where id = '00000000-0000-0000-0002-00000000000a';

-- Free plan --------------------------------------------------------------------------------------
update public.tenant set plan = 'free' where id = '00000000-0000-0000-0000-00000000000a';
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select is(
  (public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000000005', 'free plan')).to_host,
  true,
  'a free plan accepts a new message and sends it to the host'
);
select tests.clear_authentication();
update public.tenant set plan = 'pro' where id = '00000000-0000-0000-0000-00000000000a';

-- Guest X becomes staff of tenant A --------------------------------------------------------------
insert into public.tenant_member (tenant_id, user_id, role)
  values ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000d1', 'staff');
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000000006', 'now staff')$$,
  '42501', null,
  'a member of the tenant cannot send a guest message'
);
select tests.clear_authentication();
delete from public.tenant_member where user_id = '00000000-0000-0000-0000-0000000000d1';

-- A member who never was a guest -----------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000a1');
select throws_ok(
  $$select public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-0000000000a1', 'host')$$,
  '42501', null,
  'the owner of tenant A cannot send a guest message into a guest''s thread'
);

-- Empty content ----------------------------------------------------------------------------------
select tests.authenticate_as('00000000-0000-0000-0000-0000000000d1');
select throws_ok(
  $$select public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000000007', '')$$,
  '23514', null,
  'empty content is refused by the content length CHECK'
);
select lives_ok(
  $$select public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000000008', 'back to normal')$$,
  'guest X sends again once every rule passes'
);

-- Anon and agent ---------------------------------------------------------------------------------
select tests.authenticate_as_anon();
select throws_ok(
  $$select public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-000000000009', 'anon')$$,
  '42501', null,
  'anon cannot call send_guest_message'
);

select tests.authenticate_as_agent('00000000-0000-0000-0000-00000000000a');
select throws_ok(
  $$select public.send_guest_message('00000000-0000-0000-0004-00000000000a',
    '00000000-0000-0000-0008-00000000000a', 'agent')$$,
  '42501', 'send_guest_message requires a logged-in user',
  'an agent token (no sub) cannot send a guest message'
);

-- Final count ------------------------------------------------------------------------------------
select tests.clear_authentication();
select is(
  (select count(*)::int from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000a'),
  7,
  'conversation A holds the two seeded rows plus the five accepted inserts'
);
select is(
  (select count(*)::int from public.message
    where conversation_id = '00000000-0000-0000-0004-00000000000b'),
  2,
  'conversation B is untouched'
);

select * from finish();
rollback;
