-- A guest message insert re-checks chat availability and membership (issue #24,
-- docs/design/multi-tenant.md section 9 "Hosts and guests" and D8). Check a rule where the action
-- happens: until now only opening a conversation (ensure_conversation, conversation_insert_guest)
-- checked chat availability and refused members of the unit's tenant, so a guest kept posting
-- into an existing thread after chat was turned off, the plan dropped to free, the unit was
-- deleted or the guest joined the tenant.
--
-- A guest message insert now also requires public.unit_chat_available on the conversation's unit
-- (a null unit, left after the unit is deleted, takes no new guest message) and refuses a member
-- of the conversation's tenant. Reads are unchanged. Both helpers are existing security definer
-- functions that read no table whose policy reads public.message, so there is no recursion.

drop policy message_insert_guest on public.message;

create policy message_insert_guest on public.message
  for insert to authenticated
  with check (
    role = 'guest'
    and reply_to_message_id is null
    and read_at is null
    and created_at = now()
    and tenant_id not in (select private.member_tenant_ids())
    and (tenant_id, conversation_id) in (
      select c.tenant_id, c.id from public.conversation c
      where c.guest_id in (select private.current_guest_ids())
        and c.property_unit_id is not null
        and public.unit_chat_available(c.property_unit_id)
    )
  );
