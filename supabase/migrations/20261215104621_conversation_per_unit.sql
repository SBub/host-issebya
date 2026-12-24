-- One conversation per guest per unit (issue #44).
--
-- Chat availability, the guest insert policies and the agent's facts all read the conversation's
-- property_unit_id, but the UNIQUE and ensure_conversation were per property, so a second unit of
-- a property reused the first unit's thread. The UNIQUE moves to (guest_id, property_unit_id) and
-- ensure_conversation finds or creates the thread of the unit asked about.
--
-- property_id stays: it backs the composite foreign keys and the host inbox by property. Nulls
-- never collide in the UNIQUE; a thread whose unit was deleted (property_unit_id null) accepts no
-- new messages (message_insert_guest requires unit_chat_available), so it is history only.

-- Refuses to apply on a database where one guest already has two threads on one unit; they must be
-- merged by hand first. A function, so pgTAP can prove it fires.
create function private.assert_unique_unit_conversations()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.conversation
    where property_unit_id is not null
    group by guest_id, property_unit_id
    having count(*) > 1
  ) then
    raise exception 'conversation has duplicate (guest_id, property_unit_id) rows; merge them before applying this migration';
  end if;
end;
$$;

revoke all on function private.assert_unique_unit_conversations() from public, anon, authenticated;

select private.assert_unique_unit_conversations();

alter table public.conversation drop constraint conversation_guest_id_property_id_key;

-- One thread per guest per unit (D2, D3, issue #44).
alter table public.conversation
  add constraint conversation_guest_id_property_unit_id_key unique (guest_id, property_unit_id);

comment on table public.conversation is 'One chat thread between a guest and a host about one unit.';

-- Same signature, security and checks as 20261214094327_hosts_no_self_chat_drop_closed_status.sql;
-- only the conflict target and the final lookup move from the property to the unit.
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
  -- Named, because the parameter property_unit_id makes the column list ambiguous.
  on conflict on constraint conversation_guest_id_property_unit_id_key do nothing;

  select * into v_row
  from public.conversation c
  where c.guest_id = v_guest and c.property_unit_id = ensure_conversation.property_unit_id;

  return v_row;
end;
$$;

revoke all on function public.ensure_conversation(uuid) from public, anon;
grant execute on function public.ensure_conversation(uuid) to authenticated;
