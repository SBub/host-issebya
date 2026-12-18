-- public.conversation_guest_stays() (issue #215, D5): the confirmed stays of the guest of the agent
-- token's conversation on that conversation's unit, so the tenant agent's availability guard does
-- not re-check the guest's own stay (the calendar correctly reports it as busy). Read only, agent
-- token only. public.booking keeps no agent policy: this function is the agent's only read of it.

create or replace function public.conversation_guest_stays()
returns table (check_in date, check_out date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_conversation uuid := private.agent_conversation_id();
begin
  if v_conversation is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- The tenant match keeps a token whose tenant_id and conversation_id disagree from reading
  -- another tenant's bookings.
  return query
    select b.start_date, b.end_date
    from public.conversation c
    join public.booking b
      on b.tenant_id = c.tenant_id
      and b.guest_id = c.guest_id
      and b.property_unit_id = c.property_unit_id
    where c.id = v_conversation
      and c.tenant_id = (select private.agent_tenant_id())
      and b.status = 'confirmed'
    order by b.start_date;
end;
$$;

revoke all on function public.conversation_guest_stays() from public, anon, authenticated;
grant execute on function public.conversation_guest_stays() to authenticated;

comment on function public.conversation_guest_stays() is
  'The confirmed stays ([), check-out exclusive) of the guest of the agent token''s conversation on that conversation''s unit, so the availability guard does not check the guest''s own stay. Agent token only, 42501 for anyone else (issue #215, D5).';
