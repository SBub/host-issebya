-- M1.3 The agent replies once, with a per-conversation agent token (issue #32,
-- docs/design/multi-tenant.md D3, D4 and the M1.3 per-conversation decision).
--
-- 1. The agent token gains a conversation_id claim: {"role": "authenticated", "tenant_id": ...,
--    "conversation_id": ..., no sub}. private.agent_conversation_id() returns it, and null for any
--    token with a sub (a user) or without a tenant_id.
-- 2. The agent policies on conversation, message, message_turn and guest_memory now also require
--    the token's conversation, so a bug or a prompt injection in one chat cannot read or write
--    another guest's thread of the same host. tenant, property, property_unit and kb_document stay
--    tenant-wide (the agent needs the host's facts). guest_select_agent reads public.conversation
--    under RLS, so it narrows to the conversation's guest without a change.
-- 3. public.save_assistant_reply(reply_to_message_id, content, turn): the agent's only write path
--    for a reply. Security invoker, one transaction, idempotent on the partial UNIQUE
--    message_assistant_reply_to_message_id_key: a retried run returns the reply already stored.
-- 4. public.unanswered_guest_messages(): ids of guest messages that lost their event (dual write
--    repair, D3), for the service role sweeper only.

-- 1. Conversation claim ------------------------------------------------------------------------

create or replace function private.agent_conversation_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select case
    when (select auth.jwt()) ->> 'sub' is null and (select auth.jwt()) ->> 'tenant_id' is not null
      then ((select auth.jwt()) ->> 'conversation_id')::uuid
  end;
$$;

revoke all on function private.agent_conversation_id() from public;
grant execute on function private.agent_conversation_id() to authenticated;

-- 2. Agent policies narrowed to the token's conversation ---------------------------------------

drop policy conversation_select_agent on public.conversation;
drop policy conversation_update_agent on public.conversation;

create policy conversation_select_agent on public.conversation
  for select to authenticated
  using (
    tenant_id = (select private.agent_tenant_id())
    and id = (select private.agent_conversation_id())
  );

create policy conversation_update_agent on public.conversation
  for update to authenticated
  using (
    tenant_id = (select private.agent_tenant_id())
    and id = (select private.agent_conversation_id())
  )
  with check (
    tenant_id = (select private.agent_tenant_id())
    and id = (select private.agent_conversation_id())
  );

drop policy message_select_agent on public.message;
drop policy message_insert_agent on public.message;

create policy message_select_agent on public.message
  for select to authenticated
  using (
    tenant_id = (select private.agent_tenant_id())
    and conversation_id = (select private.agent_conversation_id())
  );

create policy message_insert_agent on public.message
  for insert to authenticated
  with check (
    role = 'assistant'
    and tenant_id = (select private.agent_tenant_id())
    and conversation_id = (select private.agent_conversation_id())
  );

drop policy message_turn_select_agent on public.message_turn;
drop policy message_turn_insert_agent on public.message_turn;

create policy message_turn_select_agent on public.message_turn
  for select to authenticated
  using (
    tenant_id = (select private.agent_tenant_id())
    and conversation_id = (select private.agent_conversation_id())
  );

-- Only for an assistant message: a guest message never carries turn data.
create policy message_turn_insert_agent on public.message_turn
  for insert to authenticated
  with check (
    tenant_id = (select private.agent_tenant_id())
    and conversation_id = (select private.agent_conversation_id())
    and exists (
      select 1 from public.message m
      where m.tenant_id = message_turn.tenant_id
        and m.conversation_id = message_turn.conversation_id
        and m.id = message_turn.message_id
        and m.role = 'assistant'
    )
  );

-- Only the guest of the token's conversation. conversation policies never read guest_memory, so
-- there is no recursion.
drop policy guest_memory_select_agent on public.guest_memory;
drop policy guest_memory_insert_agent on public.guest_memory;
drop policy guest_memory_update_agent on public.guest_memory;

create policy guest_memory_select_agent on public.guest_memory
  for select to authenticated
  using (
    tenant_id = (select private.agent_tenant_id())
    and guest_id in (
      select c.guest_id from public.conversation c
      where c.id = (select private.agent_conversation_id())
        and c.tenant_id = guest_memory.tenant_id
    )
  );

create policy guest_memory_insert_agent on public.guest_memory
  for insert to authenticated
  with check (
    tenant_id = (select private.agent_tenant_id())
    and guest_id in (
      select c.guest_id from public.conversation c
      where c.id = (select private.agent_conversation_id())
        and c.tenant_id = guest_memory.tenant_id
    )
  );

create policy guest_memory_update_agent on public.guest_memory
  for update to authenticated
  using (
    tenant_id = (select private.agent_tenant_id())
    and guest_id in (
      select c.guest_id from public.conversation c
      where c.id = (select private.agent_conversation_id())
        and c.tenant_id = guest_memory.tenant_id
    )
  )
  with check (
    tenant_id = (select private.agent_tenant_id())
    and guest_id in (
      select c.guest_id from public.conversation c
      where c.id = (select private.agent_conversation_id())
        and c.tenant_id = guest_memory.tenant_id
    )
  );

-- 3. save_assistant_reply ----------------------------------------------------------------------
-- turn is stored as message_turn.turn_messages: {"messages": [...], "model": ..., "input_tokens":
-- ..., "output_tokens": ..., "started_at": ..., "finished_at": ..., "fallback": ...}.

create function public.save_assistant_reply(
  reply_to_message_id uuid,
  content text,
  turn jsonb
)
returns public.message
language plpgsql
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_target public.message;
  v_row public.message;
begin
  if (select private.agent_tenant_id()) is null
    or (select private.agent_conversation_id()) is null then
    raise exception 'save_assistant_reply requires an agent token' using errcode = '42501';
  end if;

  -- RLS limits this read to the token's conversation.
  select * into v_target
  from public.message m
  where m.id = save_assistant_reply.reply_to_message_id;
  if not found then
    raise exception 'message not found' using errcode = '42501';
  end if;

  select * into v_row
  from public.message m
  where m.reply_to_message_id = v_target.id and m.role = 'assistant';
  if found then
    return v_row;
  end if;

  insert into public.message (tenant_id, conversation_id, role, content, reply_to_message_id)
  values (
    v_target.tenant_id,
    v_target.conversation_id,
    'assistant',
    save_assistant_reply.content,
    v_target.id
  )
  on conflict (reply_to_message_id) where role = 'assistant' do nothing
  returning * into v_row;

  if v_row.id is not null then
    insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
    values (v_row.id, v_row.tenant_id, v_row.conversation_id, save_assistant_reply.turn);
  end if;

  -- A racing second save inserted nothing: return the first one.
  select * into v_row
  from public.message m
  where m.reply_to_message_id = v_target.id and m.role = 'assistant';

  return v_row;
end;
$$;

comment on function public.save_assistant_reply(uuid, text, jsonb) is
  'Saves the one assistant reply to a guest message with its message_turn and returns it; returns the stored reply on a repeat. Agent token only, security invoker (issue #32, D3).';

revoke all on function public.save_assistant_reply(uuid, text, jsonb) from public, anon;
grant execute on function public.save_assistant_reply(uuid, text, jsonb) to authenticated;

-- 4. unanswered_guest_messages -----------------------------------------------------------------
-- The newest guest message of each conversation, between min_age and max_age old, with no
-- assistant reply, on a unit with chat available. max_age stops a chat-off or broken thread from
-- being re-sent forever. Ids only: the sweeper re-sends events and never reads content.

create index message_guest_created_at_idx
  on public.message (created_at) where role = 'guest';

create function public.unanswered_guest_messages(
  min_age interval default '1 minute',
  max_age interval default '1 hour',
  max_rows integer default 100
)
returns table (tenant_id uuid, conversation_id uuid, message_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select n.tenant_id, n.conversation_id, n.id
  from (
    select distinct on (m.conversation_id) m.tenant_id, m.conversation_id, m.id, m.created_at
    from public.message m
    where m.role = 'guest'
      and m.created_at >= now() - unanswered_guest_messages.max_age
    order by m.conversation_id, m.created_at desc, m.id desc
  ) n
  join public.conversation c on c.tenant_id = n.tenant_id and c.id = n.conversation_id
  where n.created_at <= now() - unanswered_guest_messages.min_age
    and c.property_unit_id is not null
    and public.unit_chat_available(c.property_unit_id)
    and not exists (
      select 1 from public.message r
      where r.reply_to_message_id = n.id and r.role = 'assistant'
    )
  order by n.created_at
  limit least(greatest(unanswered_guest_messages.max_rows, 0), 500);
$$;

comment on function public.unanswered_guest_messages(interval, interval, integer) is
  'Ids of the newest unanswered guest message per conversation, for the service role sweeper that re-sends lost agent events (issue #32, D3).';

revoke all on function public.unanswered_guest_messages(interval, interval, integer)
  from public, anon, authenticated;
grant execute on function public.unanswered_guest_messages(interval, interval, integer)
  to service_role;
