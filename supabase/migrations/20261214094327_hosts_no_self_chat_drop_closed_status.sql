-- Hosts cannot chat on their own units; no closed conversation status (issue #22;
-- docs/design/multi-tenant.md D2 and section 9 "Hosts and guests").
--
-- 1. A member (owner or staff) of a tenant cannot open a guest conversation on that tenant's
--    units: ensure_conversation refuses it (42501) and the guest conversation insert policy
--    refuses a direct PostgREST insert. A host still chats on other tenants' units.
-- 2. The conversation status set is open, waiting_for_host, human. One thread per guest per
--    property, kept forever, so closed and its reopen logic are removed.

-- 2. No closed status --------------------------------------------------------------------------

update public.conversation set status = 'open' where status = 'closed';

alter table public.conversation drop constraint conversation_status_check;

alter table public.conversation add constraint conversation_status_check
  check (status in ('open', 'waiting_for_host', 'human'));

-- Same as 20261213154207_close_guest_side_holes.sql without the status condition: a guest posts
-- into their own thread whatever its status.
drop policy message_insert_guest on public.message;

create policy message_insert_guest on public.message
  for insert to authenticated
  with check (
    role = 'guest'
    and reply_to_message_id is null
    and read_at is null
    and created_at = now()
    and (tenant_id, conversation_id) in (
      select tenant_id, id from public.conversation
      where guest_id in (select private.current_guest_ids())
    )
  );

-- 1 and 2. ensure_conversation -----------------------------------------------------------------
-- Same signature and return type, still security invoker. The membership check comes after the
-- guest row check, so a member without a guest row still gets P0002.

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

  if v_tenant in (select private.member_tenant_ids()) then
    raise exception 'a host cannot chat on their own property' using errcode = '42501';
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

  return v_row;
end;
$$;

revoke all on function public.ensure_conversation(uuid) from public, anon;
grant execute on function public.ensure_conversation(uuid) to authenticated;

drop function private.reopen_closed_conversation(uuid);

-- 1. No guest conversation on the caller's own tenant ------------------------------------------

drop policy conversation_insert_guest on public.conversation;

create policy conversation_insert_guest on public.conversation
  for insert to authenticated
  with check (
    guest_id in (select private.current_guest_ids())
    and status = 'open'
    and property_unit_id is not null
    and public.unit_chat_available(property_unit_id)
    and tenant_id not in (select private.member_tenant_ids())
  );
