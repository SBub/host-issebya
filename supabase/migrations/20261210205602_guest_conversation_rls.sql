-- M0.2 Row Level Security for guests, conversations, messages and the knowledge base
-- (docs/design/multi-tenant.md D3, D4).
--
-- Three kinds of caller, every policy `to authenticated` (no policy for anon, so anon reads 0
-- rows), every UPDATE policy with both `using` and `with check`:
-- - Tenant members (owners and staff), with the member shape of M0.1:
--     tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
-- - Guests (Supabase Auth email OTP): only their own guest row, conversations and messages.
--   Guests never read kb_document (it holds door codes) nor guest_memory.
-- - Agent runs (D4, option 1): a JWT `{"role": "authenticated", "tenant_id": "<uuid>"}` with no
--   sub. Supabase user tokens carry user-editable data only under user_metadata / app_metadata,
--   never as a top-level tenant_id, and private.agent_tenant_id() also ignores the claim whenever
--   sub is present, so a user token can never act as an agent.
--
-- Recursion: the guest member and agent policies read conversation; if conversation policies
-- read guest under RLS, Postgres raises 42P17. Guest policies therefore use the security definer
-- helper private.current_guest_ids(), the same way M0.1 reads tenant_member.
--
-- Column privileges: RLS limits rows, not columns, and Supabase grants table-wide UPDATE to anon
-- and authenticated. Where a row-level UPDATE policy alone would let a caller re-point a row
-- (a member moving a thread to another guest), UPDATE is narrowed to the editable columns.

alter table public.guest enable row level security;
alter table public.guest_memory enable row level security;
alter table public.conversation enable row level security;
alter table public.message enable row level security;
alter table public.kb_document enable row level security;

-- Helpers --------------------------------------------------------------------------------------

-- The guest ids of the caller (at most one), read without RLS.
create or replace function private.current_guest_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from public.guest where user_id = (select auth.uid());
$$;

-- The tenant of an agent token, or null for any token that has a sub (a user).
create or replace function private.agent_tenant_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select case
    when (select auth.jwt()) ->> 'sub' is null then ((select auth.jwt()) ->> 'tenant_id')::uuid
  end;
$$;

revoke all on function private.current_guest_ids() from public;
revoke all on function private.agent_tenant_id() from public;

grant execute on function private.current_guest_ids() to authenticated;
grant execute on function private.agent_tenant_id() to authenticated;

-- Agent reads of the M0.1 tables ---------------------------------------------------------------
-- Select only: the agent never writes tenant, property or property_unit, and never reads
-- tenant_member.

create policy tenant_select_agent on public.tenant
  for select to authenticated
  using (id = (select private.agent_tenant_id()));

create policy property_select_agent on public.property
  for select to authenticated
  using (tenant_id = (select private.agent_tenant_id()));

create policy property_unit_select_agent on public.property_unit
  for select to authenticated
  using (tenant_id = (select private.agent_tenant_id()));

-- guest ----------------------------------------------------------------------------------------
-- A guest reads, creates and renames their own row. Members and the agent read the guests that
-- have a conversation in their tenant. No delete policy: the row goes with the auth user.

create policy guest_select_own on public.guest
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy guest_insert_own on public.guest
  for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy guest_update_own on public.guest
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy guest_select_member on public.guest
  for select to authenticated
  using (
    id in (
      select guest_id from public.conversation
      where tenant_id in (
        select tenant_id from public.tenant_member where user_id = (select auth.uid())
      )
    )
  );

create policy guest_select_agent on public.guest
  for select to authenticated
  using (
    id in (
      select guest_id from public.conversation
      where tenant_id = (select private.agent_tenant_id())
    )
  );

-- A guest never re-points their row to another login.
revoke update on table public.guest from anon, authenticated;
grant update (name) on table public.guest to authenticated;

-- guest_memory ---------------------------------------------------------------------------------
-- Written by the agent, read by members, deleted by owners. Never visible to guests.

create policy guest_memory_select_member on public.guest_memory
  for select to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy guest_memory_delete_owner on public.guest_memory
  for delete to authenticated
  using (
    tenant_id in (
      select tenant_id from public.tenant_member
      where user_id = (select auth.uid()) and role = 'owner'
    )
  );

create policy guest_memory_select_agent on public.guest_memory
  for select to authenticated
  using (tenant_id = (select private.agent_tenant_id()));

create policy guest_memory_insert_agent on public.guest_memory
  for insert to authenticated
  with check (tenant_id = (select private.agent_tenant_id()));

create policy guest_memory_update_agent on public.guest_memory
  for update to authenticated
  using (tenant_id = (select private.agent_tenant_id()))
  with check (tenant_id = (select private.agent_tenant_id()));

-- No re-pointing memory to another guest.
revoke update on table public.guest_memory from anon, authenticated;
grant update (preferences_summary) on table public.guest_memory to authenticated;

-- conversation ---------------------------------------------------------------------------------
-- Members read and change the status, owners delete. A guest reads their own threads and opens
-- new ones (status open only). The agent reads and changes the status.

create policy conversation_select_member on public.conversation
  for select to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy conversation_update_member on public.conversation
  for update to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  )
  with check (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy conversation_delete_owner on public.conversation
  for delete to authenticated
  using (
    tenant_id in (
      select tenant_id from public.tenant_member
      where user_id = (select auth.uid()) and role = 'owner'
    )
  );

create policy conversation_select_guest on public.conversation
  for select to authenticated
  using (guest_id in (select private.current_guest_ids()));

create policy conversation_insert_guest on public.conversation
  for insert to authenticated
  with check (guest_id in (select private.current_guest_ids()) and status = 'open');

create policy conversation_select_agent on public.conversation
  for select to authenticated
  using (tenant_id = (select private.agent_tenant_id()));

create policy conversation_update_agent on public.conversation
  for update to authenticated
  using (tenant_id = (select private.agent_tenant_id()))
  with check (tenant_id = (select private.agent_tenant_id()));

-- Only the status changes: moving a thread to another guest would push it into their view.
revoke update on table public.conversation from anon, authenticated;
grant update (status) on table public.conversation to authenticated;

-- message --------------------------------------------------------------------------------------
-- Append-only for every caller but the service role. Each caller inserts only its own role:
-- members `host`, guests `guest`, the agent `assistant`.
-- A guest message carries no turn_messages: they are replayed into the model as tool calls and
-- results, so a guest who could write them could forge a tool result (a fake price).
-- reply_to_message_id is reserved for assistant and host replies.

create policy message_select_member on public.message
  for select to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy message_insert_host on public.message
  for insert to authenticated
  with check (
    role = 'host'
    and tenant_id in (
      select tenant_id from public.tenant_member where user_id = (select auth.uid())
    )
  );

create policy message_select_guest on public.message
  for select to authenticated
  using (
    conversation_id in (
      select id from public.conversation
      where guest_id in (select private.current_guest_ids())
    )
  );

-- Matches tenant_id and conversation_id together, so a guest cannot label a message with another
-- tenant's id.
create policy message_insert_guest on public.message
  for insert to authenticated
  with check (
    role = 'guest'
    and turn_messages is null
    and reply_to_message_id is null
    and (tenant_id, conversation_id) in (
      select tenant_id, id from public.conversation
      where guest_id in (select private.current_guest_ids())
    )
  );

create policy message_select_agent on public.message
  for select to authenticated
  using (tenant_id = (select private.agent_tenant_id()));

create policy message_insert_agent on public.message
  for insert to authenticated
  with check (role = 'assistant' and tenant_id = (select private.agent_tenant_id()));

revoke update, delete on table public.message from anon, authenticated;

-- kb_document ----------------------------------------------------------------------------------
-- Members read, insert and update; owners delete; the agent reads. Never visible to guests.
-- Table-wide UPDATE stays: members edit content and scope inside their tenant, and the
-- immutability trigger plus the composite foreign keys hold the tenant.

create policy kb_document_select_member on public.kb_document
  for select to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy kb_document_insert_member on public.kb_document
  for insert to authenticated
  with check (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy kb_document_update_member on public.kb_document
  for update to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  )
  with check (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy kb_document_delete_owner on public.kb_document
  for delete to authenticated
  using (
    tenant_id in (
      select tenant_id from public.tenant_member
      where user_id = (select auth.uid()) and role = 'owner'
    )
  );

create policy kb_document_select_agent on public.kb_document
  for select to authenticated
  using (tenant_id = (select private.agent_tenant_id()));
