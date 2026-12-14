-- M0.3b host and guest profiles, chat opt-in per unit (issue #19; docs/design/multi-tenant.md
-- section 9 "Hosts and guests", D2, D3, D4, D8).
--
-- 3. One owned tenant per login: a partial UNIQUE on tenant_member (user_id) where role = 'owner',
--    and public.create_tenant refuses a second tenant with a clear 23505 error.
-- 4. Chat opt-in per unit: property_unit.chat_enabled (default false). public.unit_chat_available
--    is true only for an enabled unit of a tenant on a plan other than 'free'. get_public_unit
--    returns it as chat_available, ensure_conversation refuses an unavailable unit, and the guest
--    conversation insert policy requires it so a direct PostgREST insert cannot bypass the check.
-- 8. A reply (reply_to_message_id) must point at a guest message.
-- 9. ensure_conversation reopens a closed conversation; human and waiting_for_host stay as they are.

-- 3. One owned tenant per login ----------------------------------------------------------------

-- A login owns at most one tenant; staff rows are unconstrained.
create unique index tenant_member_one_owned_tenant_per_user_key
  on public.tenant_member (user_id) where role = 'owner';

comment on index public.tenant_member_one_owned_tenant_per_user_key is 'A login owns at most one tenant; staff memberships are unconstrained.';

-- Same signature as M0.1. The explicit check gives a clear message; the UNIQUE still backs it
-- under a race (same errcode, and the whole call rolls back, so no orphan tenant is left).
create or replace function public.create_tenant(name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_tenant uuid;
begin
  if v_user is null then
    raise exception 'create_tenant requires an authenticated user' using errcode = '42501';
  end if;

  if exists (
    select 1 from public.tenant_member where user_id = v_user and role = 'owner'
  ) then
    raise exception 'this login already owns a tenant' using errcode = '23505';
  end if;

  insert into public.tenant (name) values (create_tenant.name) returning id into v_tenant;

  insert into public.tenant_member (tenant_id, user_id, role) values (v_tenant, v_user, 'owner');

  return v_tenant;
end;
$$;

revoke all on function public.create_tenant(text) from public, anon;
grant execute on function public.create_tenant(text) to authenticated;

-- 4. Chat opt-in per unit ----------------------------------------------------------------------
-- No grant change: property_unit keeps table-wide UPDATE, so property_unit_update_member already
-- lets owners and staff change the flag inside their tenant.

alter table public.property_unit
  add column chat_enabled boolean not null default false;

comment on column public.property_unit.chat_enabled is 'The host turned the AI chat on for this unit. Chat is available only when this is true and the tenant plan includes it (public.unit_chat_available).';

-- Security definer: a guest cannot read property_unit or tenant. It returns one boolean for one
-- id and lists nothing. An unknown unit is false.
create or replace function public.unit_chat_available(p_unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select pu.chat_enabled and t.plan <> 'free'
      from public.property_unit pu
      join public.tenant t on t.id = pu.tenant_id
      where pu.id = p_unit_id
    ),
    false
  );
$$;

revoke all on function public.unit_chat_available(uuid) from public;
grant execute on function public.unit_chat_available(uuid) to anon, authenticated;

-- The return type changes, so create or replace is not enough.
drop function public.get_public_unit(uuid);

create function public.get_public_unit(unit_id uuid)
returns table (
  id uuid,
  name text,
  property_id uuid,
  property_name text,
  chat_available boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select pu.id, pu.name, p.id, p.name, pu.chat_enabled and t.plan <> 'free'
  from public.property_unit pu
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  join public.tenant t on t.id = pu.tenant_id
  where pu.id = get_public_unit.unit_id;
$$;

revoke all on function public.get_public_unit(uuid) from public;
grant execute on function public.get_public_unit(uuid) to anon, authenticated;

-- A guest opens a conversation only about a unit with chat available.
drop policy conversation_insert_guest on public.conversation;

create policy conversation_insert_guest on public.conversation
  for insert to authenticated
  with check (
    guest_id in (select private.current_guest_ids())
    and status = 'open'
    and property_unit_id is not null
    and public.unit_chat_available(property_unit_id)
  );

-- 9. Reopen a closed conversation --------------------------------------------------------------
-- Security definer: guests have no conversation UPDATE policy and must not get one (it would let
-- them set human or waiting_for_host). It only turns the caller's own closed thread back to open.

create or replace function private.reopen_closed_conversation(p_conversation_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.conversation
  set status = 'open'
  where id = p_conversation_id
    and status = 'closed'
    and guest_id in (select private.current_guest_ids());
$$;

revoke all on function private.reopen_closed_conversation(uuid) from public;
grant execute on function private.reopen_closed_conversation(uuid) to authenticated;

-- 4 and 9. ensure_conversation -----------------------------------------------------------------
-- Same signature and return type as M0.3, still security invoker.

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

  if not public.unit_chat_available(ensure_conversation.property_unit_id) then
    raise exception 'chat is not available for this unit' using errcode = '42501';
  end if;

  insert into public.conversation (tenant_id, guest_id, property_id, property_unit_id)
  values (v_tenant, v_guest, v_property, ensure_conversation.property_unit_id)
  on conflict (guest_id, property_id) do nothing;

  select * into v_row
  from public.conversation c
  where c.guest_id = v_guest and c.property_id = v_property;

  if v_row.status = 'closed' then
    perform private.reopen_closed_conversation(v_row.id);

    select * into v_row
    from public.conversation c
    where c.guest_id = v_guest and c.property_id = v_property;
  end if;

  return v_row;
end;
$$;

revoke all on function public.ensure_conversation(uuid) from public, anon;
grant execute on function public.ensure_conversation(uuid) to authenticated;

-- 8. A reply points at a guest message ---------------------------------------------------------
-- Security invoker on purpose: under RLS a caller only sees rows of its own tenant, so the trigger
-- never reveals another tenant's rows and a cross-tenant attempt still fails with the RLS 42501.
-- When the target does not exist in that conversation, the composite foreign key raises 23503.

create or replace function private.ensure_reply_to_guest_message()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.reply_to_message_id is not null and exists (
    select 1 from public.message m
    where m.tenant_id = new.tenant_id
      and m.conversation_id = new.conversation_id
      and m.id = new.reply_to_message_id
      and m.role <> 'guest'
  ) then
    raise exception 'a reply must point at a guest message' using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke all on function private.ensure_reply_to_guest_message() from public;

create trigger message_reply_to_guest_message
  before insert or update of reply_to_message_id on public.message
  for each row execute function private.ensure_reply_to_guest_message();
