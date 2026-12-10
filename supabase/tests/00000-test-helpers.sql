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

-- Two tenants, each with one property and one unit, plus a stranger. Call as postgres at the top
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

  insert into public.tenant (id, name) values
    ('00000000-0000-0000-0000-00000000000a', 'Tenant A'),
    ('00000000-0000-0000-0000-00000000000b', 'Tenant B');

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
end;
$$;

-- They only touch session settings or this throwaway local database.
grant execute on all functions in schema tests to anon, authenticated;

select plan(1);
select ok(true, 'test helpers installed');
select * from finish();
