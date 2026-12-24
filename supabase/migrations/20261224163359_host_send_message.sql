-- A host writes to a guest when no question is waiting (issue #299, docs/design/multi-tenant.md D3,
-- D9 and section 9 "Hosts and guests").
--
-- 1. message_host_conversation_id_created_at_idx: the host rate count.
-- 2. private.host_message_before_insert: at most 20 host messages per conversation per hour (PT429,
--    DETAIL: whole seconds to wait), also for a direct API insert. Every host message counts, but an
--    answer to an open question is never refused.
-- 3. public.send_host_message(conversation_id, client_message_id, content): the web app's write path
--    for a host message that answers no question. A retry returns the stored row. It never touches
--    unanswered_question: a question that is open stays open.
--
-- The guest email needs nothing new: message_host_outbox fires for every host message.

-- 1. The rate count ------------------------------------------------------------------------------

create index message_host_conversation_id_created_at_idx
  on public.message (conversation_id, created_at) where role = 'host';

-- 2. Rate limit ----------------------------------------------------------------------------------
-- Security definer: the count must not depend on the caller's policies. Only a member of the
-- conversation's tenant is counted; anyone else falls through to the RLS refusal (42501) and learns
-- nothing about the thread. The service role, postgres and the agent token have no auth.uid() and
-- are not limited.

create function private.host_message_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_oldest timestamptz;
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  select c.tenant_id into v_tenant
  from public.conversation c
  where c.id = new.conversation_id;
  if not found or v_tenant not in (select private.member_tenant_ids()) then
    return new;
  end if;

  -- A direct insert cannot backdate a message past the count.
  new.created_at := now();

  -- LANDMINE: an answer returns before the conversation is locked. answer_unanswered_question holds
  -- the question here, while a guest message locks the conversation and then the question
  -- (guest_message_to_inbox): locking the conversation for an answer would deadlock the two.
  if exists (
    select 1 from public.unanswered_question q
    where q.conversation_id = new.conversation_id
      and q.message_id = new.reply_to_message_id
      and q.status = 'open'
  ) then
    return new;
  end if;

  -- For no key update, never for update: see private.guest_message_before_insert.
  perform 1 from public.conversation c where c.id = new.conversation_id for no key update;

  -- A double send of one client id that waited on the lock: the UNIQUE settles it, not the limit.
  if not exists (
    select 1 from public.message m
    where m.conversation_id = new.conversation_id
      and m.client_message_id = new.client_message_id
  ) then
    -- The 20th newest message of the last hour, when there is one. A statement of its own, so after
    -- a lock wait it sees the message the other transaction committed.
    select m.created_at into v_oldest
    from public.message m
    where m.conversation_id = new.conversation_id
      and m.role = 'host'
      and m.created_at > now() - interval '1 hour'
    order by m.created_at desc
    offset 19
    limit 1;
    if found then
      raise exception 'too many messages in this conversation'
        using errcode = 'PT429',
          detail = greatest(
            1, ceil(extract(epoch from v_oldest + interval '1 hour' - now()))::integer
          )::text;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.host_message_before_insert() from public;

comment on function private.host_message_before_insert() is
  'Host messages: refuses the 21st message of a conversation in one hour with PT429 (DETAIL: seconds to wait) and sets created_at to now(). An answer to an open question counts but is never refused, and returns before the conversation lock (issue #299, D3, D9).';

create trigger message_host_before_insert
  before insert on public.message
  for each row
  when (new.role = 'host')
  execute function private.host_message_before_insert();

-- 3. The write path ------------------------------------------------------------------------------

create function public.send_host_message(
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
  v_content text;
  v_row public.message;
begin
  if (select auth.uid()) is null then
    raise exception 'send_host_message requires a logged-in user' using errcode = '42501';
  end if;

  -- Seeing the conversation does not prove membership: a guest sees their own thread.
  select c.tenant_id into v_tenant
  from public.conversation c
  where c.id = send_host_message.conversation_id;
  if v_tenant is null or v_tenant not in (select private.member_tenant_ids()) then
    raise exception 'conversation not found' using errcode = '42501';
  end if;

  v_content := btrim(send_host_message.content, E' \t\r\n');
  if v_content is null or char_length(v_content) not between 1 and 4000 then
    raise exception 'the message must be 1 to 4000 characters' using errcode = '22023';
  end if;
  if send_host_message.client_message_id is null then
    raise exception 'the client_message_id is required' using errcode = '22023';
  end if;

  -- A retry of a stored message returns it, also at the rate limit. An answer is not a retry.
  select * into v_row
  from public.message m
  where m.conversation_id = send_host_message.conversation_id
    and m.client_message_id = send_host_message.client_message_id
    and m.role = 'host'
    and m.reply_to_message_id is null;
  if found then
    return v_row;
  end if;

  -- The constraint name, not a column list: the parameter names equal the column names.
  insert into public.message (tenant_id, conversation_id, role, content, client_message_id)
  values (
    v_tenant,
    send_host_message.conversation_id,
    'host',
    v_content,
    send_host_message.client_message_id
  )
  on conflict on constraint message_conversation_id_client_message_id_key do nothing;

  select * into v_row
  from public.message m
  where m.conversation_id = send_host_message.conversation_id
    and m.client_message_id = send_host_message.client_message_id
    and m.role = 'host'
    and m.reply_to_message_id is null;
  if not found then
    raise exception 'the client_message_id is already used by another message'
      using errcode = '23505';
  end if;

  return v_row;
end;
$$;

comment on function public.send_host_message(uuid, uuid, text) is
  'A member writes to the guest without answering a question: checks membership (42501) and the content (1 to 4000 characters, else 22023), saves the host message once per (conversation_id, client_message_id) and returns the stored row; a client id used by any other message is refused with 23505. Leaves open questions open and never starts an assistant reply. Security invoker, RLS message_insert_host is the second gate (issue #299, D3, D9).';

revoke all on function public.send_host_message(uuid, uuid, text) from public, anon;
grant execute on function public.send_host_message(uuid, uuid, text) to authenticated;
