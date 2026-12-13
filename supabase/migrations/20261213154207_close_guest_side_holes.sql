-- M0.2b: close the guest-side holes found in the M0.2 review (issue #11).
--
-- 1. Agent turn data (tool calls and results, which can hold a door code read from kb_document)
--    moves from message.turn_messages to its own table public.message_turn. Guests, members and
--    the agent all connect as the same role `authenticated`, so a column privilege cannot hide a
--    column from guests only; RLS limits rows, not columns. A separate table with member and
--    agent policies and no guest policy is what gives "guests nothing, members and agent all".
-- 2. A guest message is stored with created_at = now() and read_at null (no backdating, no
--    arriving already read).
-- 3. Deleting a unit no longer deletes its conversations and their messages: property_unit_id
--    becomes null. kb_document keeps its cascade.
-- 4. message.content is 1 to 4000 characters for guests, 1 to 20000 for other roles.
-- 5. Every assistant message names the guest message it answers, so the one-reply UNIQUE always
--    applies.
-- 6. A guest cannot post into a closed conversation.
-- 7. property_unit.type is one of room, apartment, studio, house.
-- 8. The agent writes guest_memory only for a guest with a conversation in its tenant.

-- 7. property_unit.type ------------------------------------------------------------------------

alter table public.property_unit
  add constraint property_unit_type_check
  check (type in ('room', 'apartment', 'studio', 'house'));

-- 3. conversation survives a unit delete -------------------------------------------------------
-- The column list matters: a plain SET NULL on a composite key would also null tenant_id and
-- property_id.

alter table public.conversation drop constraint conversation_property_unit_fkey;

alter table public.conversation
  add constraint conversation_property_unit_fkey
  foreign key (tenant_id, property_id, property_unit_id)
  references public.property_unit (tenant_id, property_id, id)
  on delete set null (property_unit_id);

-- 4 and 5. message CHECKs ----------------------------------------------------------------------

alter table public.message
  add constraint message_content_length
  check (char_length(content) between 1 and case when role = 'guest' then 4000 else 20000 end);

-- The partial UNIQUE message_assistant_reply_to_message_id_key never sees two nulls as equal.
alter table public.message
  add constraint message_assistant_has_reply_to
  check (role <> 'assistant' or reply_to_message_id is not null);

-- 1. message_turn ------------------------------------------------------------------------------

create table public.message_turn (
  message_id uuid primary key,
  tenant_id uuid not null,
  conversation_id uuid not null,
  -- Model tool calls and results of an assistant turn, replayed into the next model call.
  turn_messages jsonb not null,
  created_at timestamptz not null default now(),
  -- The turn belongs to a message of the same tenant and conversation.
  constraint message_turn_message_fkey foreign key (tenant_id, conversation_id, message_id)
    references public.message (tenant_id, conversation_id, id) on delete cascade
);

-- Replaying a thread; also covers the message foreign key with the primary key.
create index message_turn_tenant_id_conversation_id_idx
  on public.message_turn (tenant_id, conversation_id);

create trigger message_turn_tenant_id_immutable
  before update of tenant_id on public.message_turn
  for each row execute function private.prevent_tenant_id_change();

comment on table public.message_turn is 'Tool calls and results of one assistant message. Read by members and the agent, never by guests. Append-only.';

insert into public.message_turn (message_id, tenant_id, conversation_id, turn_messages)
select id, tenant_id, conversation_id, turn_messages
from public.message
where turn_messages is not null;

alter table public.message_turn enable row level security;

create policy message_turn_select_member on public.message_turn
  for select to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy message_turn_select_agent on public.message_turn
  for select to authenticated
  using (tenant_id = (select private.agent_tenant_id()));

-- Only for an assistant message of the agent's tenant: a guest message never carries turn data.
create policy message_turn_insert_agent on public.message_turn
  for insert to authenticated
  with check (
    tenant_id = (select private.agent_tenant_id())
    and exists (
      select 1 from public.message m
      where m.tenant_id = message_turn.tenant_id
        and m.conversation_id = message_turn.conversation_id
        and m.id = message_turn.message_id
        and m.role = 'assistant'
    )
  );

revoke update, delete on table public.message_turn from anon, authenticated;

-- 1, 2 and 6. message without turn_messages, narrower guest insert -----------------------------
-- The old guest insert policy references turn_messages, so it goes before the column.

drop policy message_insert_guest on public.message;

alter table public.message drop column turn_messages;

-- created_at defaults to now(), the transaction start time, the same value the policy compares
-- with, so a defaulted insert always passes and any other value is refused. Only guests are
-- narrowed; member and agent policies are unchanged.
create policy message_insert_guest on public.message
  for insert to authenticated
  with check (
    role = 'guest'
    and reply_to_message_id is null
    and read_at is null
    and created_at = now()
    and (tenant_id, conversation_id) in (
      select tenant_id, id from public.conversation
      where guest_id in (select private.current_guest_ids()) and status <> 'closed'
    )
  );

-- 8. guest_memory only for guests of the agent's tenant ----------------------------------------
-- The agent reads its tenant's conversations through conversation_select_agent; conversation
-- policies never read guest_memory, so there is no recursion.

drop policy guest_memory_insert_agent on public.guest_memory;
drop policy guest_memory_update_agent on public.guest_memory;

create policy guest_memory_insert_agent on public.guest_memory
  for insert to authenticated
  with check (
    tenant_id = (select private.agent_tenant_id())
    and exists (
      select 1 from public.conversation c
      where c.tenant_id = guest_memory.tenant_id and c.guest_id = guest_memory.guest_id
    )
  );

create policy guest_memory_update_agent on public.guest_memory
  for update to authenticated
  using (
    tenant_id = (select private.agent_tenant_id())
    and exists (
      select 1 from public.conversation c
      where c.tenant_id = guest_memory.tenant_id and c.guest_id = guest_memory.guest_id
    )
  )
  with check (
    tenant_id = (select private.agent_tenant_id())
    and exists (
      select 1 from public.conversation c
      where c.tenant_id = guest_memory.tenant_id and c.guest_id = guest_memory.guest_id
    )
  );
