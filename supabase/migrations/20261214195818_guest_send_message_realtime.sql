-- A guest sends a message, saved once, shown live (issue #28, docs/design/multi-tenant.md D3).
--
-- 1. public.send_guest_message(conversation_id, client_message_id, content): the web app's only
--    write path for a guest message. The browser makes client_message_id once per message and
--    reuses it on every retry. The function returns the caller's stored row for
--    (conversation_id, client_message_id) when there is one, otherwise reads tenant_id from the
--    conversation row (never from the caller), inserts the guest message with
--    ON CONFLICT DO NOTHING on the (conversation_id, client_message_id) UNIQUE and returns the
--    stored row. A retry therefore returns the same message instead of a duplicate or an error.
--    It is security invoker: RLS message_insert_guest stays the only rule (own conversation,
--    chat available on the unit, caller not a member of the tenant); the function adds none.
-- 2. public.message joins the supabase_realtime publication so the guest page sees new rows live.
--    This is safe because Realtime evaluates the SELECT policies (message_select_guest,
--    message_select_member, message_select_agent) for each subscriber, so a subscriber only ever
--    receives rows they could read. public.message_turn (the agent's tool results) is
--    deliberately not published.

create function public.send_guest_message(
  conversation_id uuid,
  client_message_id uuid,
  content text
)
returns public.message
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_row public.message;
begin
  if (select auth.uid()) is null then
    raise exception 'send_guest_message requires a logged-in user' using errcode = '42501';
  end if;

  -- A retry of a message that is already stored returns it, even if chat went off since. RLS
  -- limits this read to rows the caller can see.
  select * into v_row
  from public.message m
  where m.conversation_id = send_guest_message.conversation_id
    and m.client_message_id = send_guest_message.client_message_id;
  if found then
    return v_row;
  end if;

  -- tenant_id comes from the conversation row. A guest only sees their own threads; a member's
  -- view of the conversation is refused by the insert policy below.
  select c.tenant_id into v_tenant
  from public.conversation c
  where c.id = send_guest_message.conversation_id;
  if v_tenant is null then
    raise exception 'conversation not found' using errcode = '42501';
  end if;

  -- The constraint name, not a column list: the parameter names equal the column names.
  insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
  values (
    v_tenant,
    send_guest_message.conversation_id,
    'guest',
    send_guest_message.content,
    send_guest_message.client_message_id
  )
  on conflict on constraint message_conversation_id_client_message_id_key do nothing;

  select * into v_row
  from public.message m
  where m.conversation_id = send_guest_message.conversation_id
    and m.client_message_id = send_guest_message.client_message_id;

  return v_row;
end;
$$;

comment on function public.send_guest_message(uuid, uuid, text) is
  'Saves a guest message once per (conversation_id, client_message_id) and returns the stored row; security invoker, RLS message_insert_guest decides (issue #28, D3).';

revoke all on function public.send_guest_message(uuid, uuid, text) from public, anon;
grant execute on function public.send_guest_message(uuid, uuid, text) to authenticated;

alter publication supabase_realtime add table public.message;
