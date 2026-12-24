-- M0.3 functions behind the web app's login, unit page and "Chat with us"
-- (docs/design/multi-tenant.md section 3, D2, D3, D4).
--
-- - public.get_public_unit(unit_id): the public read path of a unit page, ids and names only.
--   A function, not a policy or a view: RLS limits rows, not columns, and guests and members
--   share the role `authenticated`, so a select policy on property_unit (or a security_invoker
--   view over it, which needs that policy underneath) would expose ical_export_token, prices,
--   embeddings and hashes to every logged-in guest. A security definer view is ruled out by D4.
--   Keyed by id, it returns one unit and cannot list every tenant's units.
-- - private.unit_location(unit_id): the tenant and property of a unit, read without RLS, for
--   ensure_conversation only (private is not exposed through PostgREST).
-- - public.ensure_guest(name) and public.ensure_conversation(property_unit_id): idempotent
--   creates that lean on the D2 UNIQUEs guest (user_id) and conversation (guest_id, property_id),
--   so a double click or two tabs never create a second row. Both are security invoker: the
--   M0.2 guest policies decide what the caller may insert and read. The browser sends only the
--   unit id; tenant_id and property_id come from the database.

-- Public unit read ------------------------------------------------------------------------------
-- There is no published flag yet, so every unit is readable by id. M1 adds the flag and this
-- function filters on it.

create or replace function public.get_public_unit(unit_id uuid)
returns table (id uuid, name text, property_id uuid, property_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select pu.id, pu.name, p.id, p.name
  from public.property_unit pu
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  where pu.id = get_public_unit.unit_id;
$$;

revoke all on function public.get_public_unit(uuid) from public;
grant execute on function public.get_public_unit(uuid) to anon, authenticated;

-- Unit location -------------------------------------------------------------------------------

create or replace function private.unit_location(unit_id uuid)
returns table (tenant_id uuid, property_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select pu.tenant_id, pu.property_id
  from public.property_unit pu
  where pu.id = unit_location.unit_id;
$$;

revoke all on function private.unit_location(uuid) from public;
grant execute on function private.unit_location(uuid) to authenticated;

-- ensure_guest ----------------------------------------------------------------------------------
-- Creates the caller's guest row once and returns it. An existing name is never overwritten.

create or replace function public.ensure_guest(name text default null)
returns public.guest
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_row public.guest;
begin
  if v_user is null then
    raise exception 'ensure_guest requires a logged-in user' using errcode = '42501';
  end if;

  insert into public.guest (user_id, name)
  values (v_user, ensure_guest.name)
  on conflict (user_id) do nothing;

  select * into v_row from public.guest where user_id = v_user;
  return v_row;
end;
$$;

revoke all on function public.ensure_guest(text) from public, anon;
grant execute on function public.ensure_guest(text) to authenticated;

-- ensure_conversation ---------------------------------------------------------------------------
-- Opens the caller's single conversation with the property of a unit, or returns the existing
-- one. The first unit asked about stays on the thread; a later unit of the same property returns
-- the same conversation unchanged.

create or replace function public.ensure_conversation(property_unit_id uuid)
returns public.conversation
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_guest uuid;
  v_tenant uuid;
  v_property uuid;
  v_row public.conversation;
begin
  if v_user is null then
    raise exception 'ensure_conversation requires a logged-in user' using errcode = '42501';
  end if;

  v_guest := (select g.id from private.current_guest_ids() as g (id) limit 1);
  if v_guest is null then
    raise exception 'no guest profile, call ensure_guest first' using errcode = 'P0002';
  end if;

  select l.tenant_id, l.property_id into v_tenant, v_property
  from private.unit_location(ensure_conversation.property_unit_id) as l;
  if v_tenant is null then
    raise exception 'unit not found' using errcode = 'P0002';
  end if;

  insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
  values (v_tenant, v_guest, v_property, ensure_conversation.property_unit_id)
  on conflict (guest_id, property_id) do nothing;

  select * into v_row
  from public.conversation c
  where c.guest_id = v_guest and c.property_id = v_property;
  return v_row;
end;
$$;

revoke all on function public.ensure_conversation(uuid) from public, anon;
grant execute on function public.ensure_conversation(uuid) to authenticated;
