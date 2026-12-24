-- pgTAP test helpers for the tenant isolation test library (docs/design/multi-tenant.md section 7).
--
-- Runs first (pg_prove runs files in sorted order). Not wrapped in a transaction, so the `tests`
-- schema persists for the other test files during the run. Everything is `create or replace` or
-- `if not exists`, so reruns are safe; `supabase db reset` wipes it. Lives in supabase/tests, not
-- in a migration, so it never reaches a hosted database.
--
-- Fixture (tests.seed_two_tenants), fixed UUIDs so test files can name them directly:
--   users:       owner A ...0000000000a1, staff A ...0000000000a2,
--                owner B ...0000000000b1, stranger ...0000000000c1 (no membership)
--   tenants:     A 00000000-0000-0000-0000-00000000000a, B 00000000-0000-0000-0000-00000000000b
--   properties:  A 00000000-0000-0000-0001-00000000000a, B 00000000-0000-0000-0001-00000000000b
--   units:       A 00000000-0000-0000-0002-00000000000a, B 00000000-0000-0000-0002-00000000000b
--                (ical_export_token 'token-unit-a' and 'token-unit-b')
--   guest users: guest X ...0000000000d1 (guest-x@test.local), guest Y ...0000000000d2
--                (guest-y@test.local)
--   guests:      X 00000000-0000-0000-0003-0000000000d1, Y 00000000-0000-0000-0003-0000000000d2
--   conversations: A 00000000-0000-0000-0004-00000000000a (tenant A, guest X, property A, unit A),
--                B 00000000-0000-0000-0004-00000000000b (tenant B, guest Y, property B, no unit)
--   messages:    guest message A 00000000-0000-0000-0005-00000000000a (client id
--                00000000-0000-0000-0007-00000000000a), assistant reply A ...0005-0000000000aa;
--                guest message B ...0005-00000000000b (client id ...0007-00000000000b),
--                assistant reply B ...0005-0000000000bb
--   message turns: one per assistant reply (...0005-0000000000aa tenant A, ...0005-0000000000bb
--                tenant B)
--   kb documents: A 00000000-0000-0000-0006-00000000000a (property A, whole property, entry),
--                B 00000000-0000-0000-0006-00000000000b (property B, unit B, faq)
--   guest memory: (tenant A, guest X), (tenant B, guest Y)
--   unanswered questions: A 00000000-0000-0000-0008-00000000000a (open, on guest message A),
--                B 00000000-0000-0000-0008-00000000000b (open, on guest message B)
--   iCal feeds:  A 00000000-0000-0000-0009-00000000000a (unit A, airbnb,
--                https://www.airbnb.com/calendar/ical/a.ics?s=secret-a),
--                B 00000000-0000-0000-0009-00000000000b (unit B, booking,
--                https://admin.booking.com/hotel/b.ics?t=secret-b); next_sync_at far in the future
--                (2100), so no feed is due unless a test makes it due
--   blocked dates: A 00000000-0000-0000-000a-00000000000a (feed A, uid-a, 2030-01-10 to
--                2030-01-12), B 00000000-0000-0000-000a-00000000000b (feed B, uid-b, same range)

create extension if not exists pgtap with schema extensions;

create schema if not exists tests;
grant usage on schema tests to anon, authenticated;

-- Creates a confirmed-looking auth user with a fixed id.
create or replace function tests.create_user(p_id uuid, p_email text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into auth.users (
    id, email, aud, role, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  )
  values (
    p_id, p_email, 'authenticated', 'authenticated',
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
  );
  return p_id;
end;
$$;

-- Act as a logged-in user for the rest of the transaction (what PostgREST does per request).
create or replace function tests.authenticate_as(p_user_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.json_build_object('sub', p_user_id, 'role', 'authenticated')::text,
    true
  );
  perform pg_catalog.set_config('role', 'authenticated', true);
end;
$$;

-- Act as an agent run of one tenant (D4, option 1): role authenticated, a top-level tenant_id
-- claim and no sub, for the rest of the transaction.
create or replace function tests.authenticate_as_agent(p_tenant_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.json_build_object('role', 'authenticated', 'tenant_id', p_tenant_id)::text,
    true
  );
  perform pg_catalog.set_config('role', 'authenticated', true);
end;
$$;

-- Act as an agent run of one conversation (issue #32): the tenant claims above plus a top-level
-- conversation_id claim. The agent policies on conversation, message, message_turn and
-- guest_memory need it; the one-argument token reads only the tenant-wide tables.
create or replace function tests.authenticate_as_agent(p_tenant_id uuid, p_conversation_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.json_build_object(
      'role', 'authenticated',
      'tenant_id', p_tenant_id,
      'conversation_id', p_conversation_id
    )::text,
    true
  );
  perform pg_catalog.set_config('role', 'authenticated', true);
end;
$$;

-- Act as an anonymous visitor (the public anon key) for the rest of the transaction.
create or replace function tests.authenticate_as_anon()
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform pg_catalog.set_config('role', 'anon', true);
end;
$$;

-- Back to postgres (bypasses RLS) to read the true state of a table. Security invoker: setting
-- the role is checked against the session user (postgres), so it works from anon or authenticated.
create or replace function tests.clear_authentication()
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform pg_catalog.set_config('request.jwt.claims', null, true);
  perform pg_catalog.set_config('role', 'postgres', true);
end;
$$;

-- Names of the public tables in which the current role can see at least one row of the tenant:
-- every table with a tenant_id column it may select, plus tenant itself by id. Reads pg_catalog, not
-- information_schema, so the list does not depend on the caller's grants; new tenant tables are
-- covered automatically.
create or replace function tests.tables_with_rows_of_tenant(p_tenant_id uuid)
returns setof text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_table text;
  v_found boolean;
begin
  if exists (select 1 from public.tenant where id = p_tenant_id) then
    return next 'tenant';
  end if;

  for v_table in
    select c.relname::text
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid
    where n.nspname = 'public'
      and c.relkind in ('r', 'p')
      and a.attname = 'tenant_id'
      and not a.attisdropped
      -- A table the role may not select at all (outbox) shows it no row.
      and pg_catalog.has_table_privilege(c.oid, 'select')
    order by c.relname
  loop
    execute pg_catalog.format(
      'select exists (select 1 from public.%I where tenant_id = $1)', v_table
    ) into v_found using p_tenant_id;
    if v_found then
      return next v_table;
    end if;
  end loop;
end;
$$;

-- Two tenants, each with one property and one unit, plus a stranger, and per tenant one guest
-- with a conversation, two messages, a knowledge base entry, guest memory and an open question, and
-- per unit one iCal feed with one blocked date. Call as postgres at the top
-- of each test file, inside its transaction.
create or replace function tests.seed_two_tenants()
returns void
language plpgsql
set search_path = ''
as $$
begin
  perform tests.create_user('00000000-0000-0000-0000-0000000000a1', 'owner-a@test.local');
  perform tests.create_user('00000000-0000-0000-0000-0000000000a2', 'staff-a@test.local');
  perform tests.create_user('00000000-0000-0000-0000-0000000000b1', 'owner-b@test.local');
  perform tests.create_user('00000000-0000-0000-0000-0000000000c1', 'stranger@test.local');

  -- On pro while the fixture is written: a guest message inserted on Free opens its own Inbox item
  -- (message_guest_to_inbox), which would collide with the fixture's questions below. Back to free
  -- at the end.
  insert into public.tenant (id, name, plan) values
    ('00000000-0000-0000-0000-00000000000a', 'Tenant A', 'pro'),
    ('00000000-0000-0000-0000-00000000000b', 'Tenant B', 'pro');

  insert into public.tenant_member (tenant_id, user_id, role) values
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'owner'),
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a2', 'staff'),
    ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', 'owner');

  insert into public.property (id, tenant_id, name, timezone) values
    ('00000000-0000-0000-0001-00000000000a', '00000000-0000-0000-0000-00000000000a',
      'Property A', 'Europe/Lisbon'),
    ('00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0000-00000000000b',
      'Property B', 'Europe/Lisbon');

  insert into public.property_unit (
    id, tenant_id, property_id, type, name, max_guests, nightly_price_cents, currency,
    ical_export_token
  ) values
    ('00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0001-00000000000a', 'apartment', 'Unit A', 2, 10000, 'EUR',
      'token-unit-a'),
    ('00000000-0000-0000-0002-00000000000b', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0001-00000000000b', 'apartment', 'Unit B', 4, 20000, 'EUR',
      'token-unit-b');

  -- Guests, their conversations, messages, knowledge base and memory.
  perform tests.create_user('00000000-0000-0000-0000-0000000000d1', 'guest-x@test.local');
  perform tests.create_user('00000000-0000-0000-0000-0000000000d2', 'guest-y@test.local');

  insert into public.guest (id, user_id, name) values
    ('00000000-0000-0000-0003-0000000000d1', '00000000-0000-0000-0000-0000000000d1', 'Guest X'),
    ('00000000-0000-0000-0003-0000000000d2', '00000000-0000-0000-0000-0000000000d2', 'Guest Y');

  insert into public.conversation (id, tenant_id, guest_id, property_id, property_unit_id) values
    ('00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0003-0000000000d1', '00000000-0000-0000-0001-00000000000a',
      '00000000-0000-0000-0002-00000000000a'),
    ('00000000-0000-0000-0004-00000000000b', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0003-0000000000d2', '00000000-0000-0000-0001-00000000000b', null);

  insert into public.message (
    id, tenant_id, conversation_id, role, content, client_message_id, reply_to_message_id
  ) values
    ('00000000-0000-0000-0005-00000000000a', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', 'guest', 'Hello A',
      '00000000-0000-0000-0007-00000000000a', null),
    ('00000000-0000-0000-0005-0000000000aa', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', 'assistant', 'Hi from A', null,
      '00000000-0000-0000-0005-00000000000a'),
    ('00000000-0000-0000-0005-00000000000b', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0004-00000000000b', 'guest', 'Hello B',
      '00000000-0000-0000-0007-00000000000b', null),
    ('00000000-0000-0000-0005-0000000000bb', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0004-00000000000b', 'assistant', 'Hi from B', null,
      '00000000-0000-0000-0005-00000000000b');

  insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages) values
    ('00000000-0000-0000-0005-0000000000aa', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a',
      '[{"type":"tool_result","content":"Door code A"}]'::jsonb),
    ('00000000-0000-0000-0005-0000000000bb', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0004-00000000000b',
      '[{"type":"tool_result","content":"Door code B"}]'::jsonb);

  insert into public.kb_document (id, tenant_id, property_id, property_unit_id, kind, title, body)
  values
    ('00000000-0000-0000-0006-00000000000a', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0001-00000000000a', null, 'entry', 'Door code A', 'The code is 1111.'),
    ('00000000-0000-0000-0006-00000000000b', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0001-00000000000b', '00000000-0000-0000-0002-00000000000b', 'faq',
      'Parking B', 'Park in the yard.');

  insert into public.guest_memory (tenant_id, guest_id, preferences_summary) values
    ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0003-0000000000d1',
      'Guest X likes quiet rooms.'),
    ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0003-0000000000d2',
      'Guest Y travels with a dog.');

  insert into public.unanswered_question (id, tenant_id, conversation_id, message_id, question)
  values
    ('00000000-0000-0000-0008-00000000000a', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0004-00000000000a', '00000000-0000-0000-0005-00000000000a',
      'Is there a crib?'),
    ('00000000-0000-0000-0008-00000000000b', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0004-00000000000b', '00000000-0000-0000-0005-00000000000b',
      'Can I bring a bike?');

  insert into public.ical_feed (id, tenant_id, property_unit_id, source, url, next_sync_at)
  values
    ('00000000-0000-0000-0009-00000000000a', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0002-00000000000a', 'airbnb',
      'https://www.airbnb.com/calendar/ical/a.ics?s=secret-a', '2100-01-01 00:00:00+00'),
    ('00000000-0000-0000-0009-00000000000b', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0002-00000000000b', 'booking',
      'https://admin.booking.com/hotel/b.ics?t=secret-b', '2100-01-01 00:00:00+00');

  insert into public.blocked_date (
    id, tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
  ) values
    ('00000000-0000-0000-000a-00000000000a', '00000000-0000-0000-0000-00000000000a',
      '00000000-0000-0000-0002-00000000000a', '00000000-0000-0000-0009-00000000000a', 'uid-a',
      '2030-01-10', '2030-01-12'),
    ('00000000-0000-0000-000a-00000000000b', '00000000-0000-0000-0000-00000000000b',
      '00000000-0000-0000-0002-00000000000b', '00000000-0000-0000-0009-00000000000b', 'uid-b',
      '2030-01-10', '2030-01-12');

  update public.tenant set plan = 'free'
    where id in ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b');
end;
$$;

-- They only touch session settings or this throwaway local database.
grant execute on all functions in schema tests to anon, authenticated;

select plan(1);
select ok(true, 'test helpers installed');
select * from finish();
