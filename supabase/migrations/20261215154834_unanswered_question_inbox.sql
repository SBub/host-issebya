-- M2.1 Escalation: unanswered questions, the host inbox and answers saved as FAQ (issue #51,
-- docs/design/multi-tenant.md D2, D3, D4, D9).
--
-- 1. public.unanswered_question: one row per guest message the agent could not answer (UNIQUE
--    message_id), composite tenant foreign keys to its conversation and guest message. The unit
--    comes from the conversation and the answer is the host message, so neither is stored here.
--    status is open, answered or dismissed; answered_by and answered_at are set by the trigger.
-- 2. RLS: members read and close their tenant's questions; the conversation agent token inserts
--    and reads the questions of its own conversation; guests and anon read nothing. Column grants
--    narrow inserts and updates to what each caller may name. The table joins supabase_realtime
--    (the host inbox badge); Realtime evaluates the select policies per subscriber.
-- 3. kb_document_source_unanswered_question_fkey, the foreign key kb_document waited for since
--    M0.2: composite with tenant_id so an FAQ never points at another tenant's question; a
--    deleted question nulls only the source column.
-- 4. public.record_unanswered_question(message_id, question): the agent's only write path,
--    idempotent per guest message.
-- 5. public.answer_unanswered_question(...): the host's answer in one transaction (close the
--    question once, insert the host message once per client_message_id, save the FAQ once).
-- 6. public.inbox_questions(max_rows): the open questions of the caller's tenants with context.
-- 7. public.conversation_host_name(conversation_id): the tenant name for the guest's chat label.

-- 1. Table -------------------------------------------------------------------------------------

create table public.unanswered_question (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  conversation_id uuid not null,
  message_id uuid not null,
  question text not null check (char_length(btrim(question)) between 1 and 1000),
  status text not null default 'open' check (status in ('open', 'answered', 'dismissed')),
  -- Null on a closed row only after its user was deleted.
  answered_by uuid null references auth.users (id) on delete set null,
  answered_at timestamptz null,
  created_at timestamptz not null default now(),
  constraint unanswered_question_closed_fields check ((status = 'open') = (answered_at is null)),
  constraint unanswered_question_conversation_fkey foreign key (tenant_id, conversation_id)
    references public.conversation (tenant_id, id) on delete cascade,
  -- The guest message is in the same conversation and tenant.
  constraint unanswered_question_message_fkey foreign key (tenant_id, conversation_id, message_id)
    references public.message (tenant_id, conversation_id, id) on delete cascade,
  -- One escalation per guest message, even when the agent run is retried (D3).
  constraint unanswered_question_message_id_key unique (message_id),
  -- Target of the kb_document foreign key below.
  constraint unanswered_question_tenant_id_id_key unique (tenant_id, id)
);

-- The inbox: open questions of a tenant, newest first.
create index unanswered_question_tenant_id_status_created_at_idx
  on public.unanswered_question (tenant_id, status, created_at);
create index unanswered_question_tenant_id_conversation_id_idx
  on public.unanswered_question (tenant_id, conversation_id);
create index unanswered_question_answered_by_idx
  on public.unanswered_question (answered_by) where answered_by is not null;

create trigger unanswered_question_tenant_id_immutable
  before update of tenant_id on public.unanswered_question
  for each row execute function private.prevent_tenant_id_change();

-- Security invoker on purpose: the message read runs under the caller's RLS, so the trigger never
-- reveals another tenant's rows; an invisible message is left to RLS (42501) and the foreign key.
-- service_role and postgres (foreign key actions, migrations, tests) only get the status rules.
create function private.unanswered_question_before_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if exists (
      select 1 from public.message m
      where m.tenant_id = new.tenant_id
        and m.conversation_id = new.conversation_id
        and m.id = new.message_id
        and m.role <> 'guest'
    ) then
      raise exception 'an escalation must point at a guest message' using errcode = '23514';
    end if;
    new.status := 'open';
    new.answered_by := null;
    new.answered_at := null;
    return new;
  end if;

  if new.tenant_id is distinct from old.tenant_id
    or new.conversation_id is distinct from old.conversation_id
    or new.message_id is distinct from old.message_id
    or new.question is distinct from old.question
    or new.created_at is distinct from old.created_at
  then
    raise exception 'only the status of a question changes' using errcode = '42501';
  end if;

  if new.status is distinct from old.status then
    if old.status <> 'open' or new.status not in ('answered', 'dismissed') then
      raise exception 'the question is already closed' using errcode = '23514';
    end if;
    new.answered_by := (select auth.uid());
    new.answered_at := now();
  elsif current_user = 'authenticated' then
    new.answered_by := old.answered_by;
    new.answered_at := old.answered_at;
  end if;

  return new;
end;
$$;

revoke all on function private.unanswered_question_before_write() from public;

create trigger unanswered_question_before_write
  before insert or update on public.unanswered_question
  for each row execute function private.unanswered_question_before_write();

comment on table public.unanswered_question is
  'A guest question the agent could not answer, handed to the host (D9). One per guest message; closed by a host answer or a dismiss.';

-- 2. RLS, privileges, Realtime -----------------------------------------------------------------
-- No guest, anon or delete policy: rows go with their conversation.

alter table public.unanswered_question enable row level security;

create policy unanswered_question_select_member on public.unanswered_question
  for select to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy unanswered_question_update_member on public.unanswered_question
  for update to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  )
  with check (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy unanswered_question_select_agent on public.unanswered_question
  for select to authenticated
  using (
    tenant_id = (select private.agent_tenant_id())
    and conversation_id = (select private.agent_conversation_id())
  );

create policy unanswered_question_insert_agent on public.unanswered_question
  for insert to authenticated
  with check (
    status = 'open'
    and tenant_id = (select private.agent_tenant_id())
    and conversation_id = (select private.agent_conversation_id())
  );

revoke insert, update, delete on table public.unanswered_question from anon, authenticated;
grant insert (tenant_id, conversation_id, message_id, question)
  on public.unanswered_question to authenticated;
grant update (status) on public.unanswered_question to authenticated;

alter publication supabase_realtime add table public.unanswered_question;

-- 3. kb_document foreign key -------------------------------------------------------------------
-- Until now nothing could be referenced, so every non-null source is dangling. Nulled without
-- touching updated_at, like the content_hash backfill in 20261215094411.

alter table public.kb_document disable trigger kb_document_set_updated_at;
update public.kb_document
  set source_unanswered_question_id = null
  where source_unanswered_question_id is not null;
alter table public.kb_document enable trigger kb_document_set_updated_at;

-- The column list keeps tenant_id (a plain SET NULL would null it). The UNIQUE
-- kb_document_source_unanswered_question_id_key already indexes the referencing column.
alter table public.kb_document
  add constraint kb_document_source_unanswered_question_fkey
  foreign key (tenant_id, source_unanswered_question_id)
  references public.unanswered_question (tenant_id, id)
  on delete set null (source_unanswered_question_id);

-- 4. record_unanswered_question ----------------------------------------------------------------

create function public.record_unanswered_question(message_id uuid, question text)
returns public.unanswered_question
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_message public.message;
  v_row public.unanswered_question;
begin
  if (select private.agent_tenant_id()) is null
    or (select private.agent_conversation_id()) is null then
    raise exception 'record_unanswered_question requires an agent token' using errcode = '42501';
  end if;

  -- RLS limits this read to the token's conversation.
  select * into v_message
  from public.message m
  where m.id = record_unanswered_question.message_id and m.role = 'guest';
  if not found then
    raise exception 'message not found' using errcode = '42501';
  end if;

  -- The constraint name, not a column list: the parameter names equal the column names.
  insert into public.unanswered_question (tenant_id, conversation_id, message_id, question)
  values (
    v_message.tenant_id,
    v_message.conversation_id,
    v_message.id,
    btrim(record_unanswered_question.question)
  )
  on conflict on constraint unanswered_question_message_id_key do nothing;

  -- A repeat (or a racing second call) returns the first row, question unchanged.
  select * into v_row
  from public.unanswered_question q
  where q.message_id = v_message.id;

  return v_row;
end;
$$;

comment on function public.record_unanswered_question(uuid, text) is
  'Records the one unanswered question of a guest message and returns it; returns the stored row on a repeat. Agent conversation token only, security invoker (issue #51, D3, D9).';

revoke all on function public.record_unanswered_question(uuid, text) from public, anon;
grant execute on function public.record_unanswered_question(uuid, text) to authenticated;

-- 5. answer_unanswered_question ----------------------------------------------------------------
-- Security invoker: unanswered_question_update_member, message_insert_host, the reply trigger,
-- kb_document_insert_member and the kb write guard all apply. Any error rolls the whole call back.
-- Two teammates racing: the second update waits on the row lock, re-reads status = 'open' and
-- changes nothing, so it returns already_answered (read committed).

create function public.answer_unanswered_question(
  question_id uuid,
  answer text,
  client_message_id uuid,
  save_to_kb boolean,
  faq_title text default null,
  faq_body text default null,
  faq_unit_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_question public.unanswered_question;
  v_conversation public.conversation;
  v_message_id uuid;
  v_closed uuid;
  v_kb public.kb_document;
begin
  if (select auth.uid()) is null then
    raise exception 'answer_unanswered_question requires a logged-in user' using errcode = '42501';
  end if;

  -- RLS: only a member of the question's tenant sees it.
  select * into v_question
  from public.unanswered_question q
  where q.id = answer_unanswered_question.question_id;
  if not found then
    raise exception 'question not found' using errcode = '42501';
  end if;

  -- A double submit returns the first result and changes nothing.
  select m.id into v_message_id
  from public.message m
  where m.conversation_id = v_question.conversation_id
    and m.client_message_id = answer_unanswered_question.client_message_id
    and m.role = 'host';

  if v_message_id is null then
    update public.unanswered_question q
      set status = 'answered'
      where q.id = v_question.id and q.status = 'open'
      returning q.id into v_closed;
    if v_closed is null then
      return jsonb_build_object('status', 'already_answered');
    end if;

    insert into public.message (
      tenant_id, conversation_id, role, content, client_message_id, reply_to_message_id
    )
    values (
      v_question.tenant_id,
      v_question.conversation_id,
      'host',
      btrim(answer_unanswered_question.answer),
      answer_unanswered_question.client_message_id,
      v_question.message_id
    )
    on conflict on constraint message_conversation_id_client_message_id_key do nothing;

    select m.id into v_message_id
    from public.message m
    where m.conversation_id = v_question.conversation_id
      and m.client_message_id = answer_unanswered_question.client_message_id;

    if answer_unanswered_question.save_to_kb then
      select * into v_conversation
      from public.conversation c
      where c.tenant_id = v_question.tenant_id and c.id = v_question.conversation_id;

      if answer_unanswered_question.faq_unit_id is not null
        and answer_unanswered_question.faq_unit_id is distinct from v_conversation.property_unit_id
      then
        raise exception 'the FAQ unit must be the conversation''s unit' using errcode = '22023';
      end if;

      insert into public.kb_document (
        tenant_id, property_id, property_unit_id, kind, title, body, source_unanswered_question_id
      )
      values (
        v_question.tenant_id,
        v_conversation.property_id,
        answer_unanswered_question.faq_unit_id,
        'faq',
        btrim(coalesce(answer_unanswered_question.faq_title, v_question.question)),
        btrim(coalesce(answer_unanswered_question.faq_body, answer_unanswered_question.answer)),
        v_question.id
      )
      on conflict on constraint kb_document_source_unanswered_question_id_key do nothing;
    end if;
  end if;

  select * into v_kb
  from public.kb_document k
  where k.source_unanswered_question_id = v_question.id;

  return jsonb_build_object(
    'status', 'answered',
    'message_id', v_message_id,
    'kb_document_id', v_kb.id,
    'kb_content_hash', v_kb.content_hash,
    'kb_updated_at', v_kb.updated_at
  );
end;
$$;

comment on function public.answer_unanswered_question(uuid, text, uuid, boolean, text, text, uuid) is
  'A host answers an open question in one transaction: closes it once, inserts the host message once per client_message_id and, when asked, saves one FAQ. Returns already_answered when a teammate won. Security invoker (issue #51, D3, D9).';

revoke all on function public.answer_unanswered_question(uuid, text, uuid, boolean, text, text, uuid)
  from public, anon;
grant execute on function public.answer_unanswered_question(uuid, text, uuid, boolean, text, text, uuid)
  to authenticated;

-- 6. inbox_questions ---------------------------------------------------------------------------
-- RLS decides every row: a guest or another tenant's member gets nothing. context holds the last
-- messages of the conversation up to and including the guest message, oldest first.

create function public.inbox_questions(max_rows integer default 50)
returns table (
  id uuid,
  tenant_id uuid,
  tenant_name text,
  conversation_id uuid,
  property_id uuid,
  property_unit_id uuid,
  unit_name text,
  guest_message text,
  question text,
  created_at timestamptz,
  context jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    q.id,
    q.tenant_id,
    t.name,
    q.conversation_id,
    c.property_id,
    c.property_unit_id,
    u.name,
    m.content,
    q.question,
    q.created_at,
    coalesce(ctx.messages, '[]'::jsonb)
  from public.unanswered_question q
  join public.tenant t on t.id = q.tenant_id
  join public.conversation c on c.tenant_id = q.tenant_id and c.id = q.conversation_id
  join public.message m
    on m.tenant_id = q.tenant_id and m.conversation_id = q.conversation_id and m.id = q.message_id
  left join public.property_unit u
    on u.tenant_id = c.tenant_id and u.property_id = c.property_id and u.id = c.property_unit_id
  left join lateral (
    select jsonb_agg(
      jsonb_build_object('role', r.role, 'content', r.content, 'created_at', r.created_at)
      order by r.created_at, r.id
    ) as messages
    from (
      select x.role, x.content, x.created_at, x.id
      from public.message x
      where x.tenant_id = q.tenant_id
        and x.conversation_id = q.conversation_id
        and (x.created_at, x.id) <= (m.created_at, m.id)
      order by x.created_at desc, x.id desc
      limit 6
    ) r
  ) ctx on true
  where q.status = 'open'
  order by q.created_at desc, q.id
  limit least(greatest(inbox_questions.max_rows, 0), 200);
$$;

comment on function public.inbox_questions(integer) is
  'Open unanswered questions of the caller''s tenants, newest first, with unit name, guest message and recent context. Security invoker, RLS decides (issue #51, D9).';

revoke all on function public.inbox_questions(integer) from public, anon;
grant execute on function public.inbox_questions(integer) to authenticated;

-- 7. conversation_host_name --------------------------------------------------------------------
-- Security definer: guests cannot read tenant. Reveals one name, only to the guest of the thread
-- or a member of its tenant; lists nothing.

create function public.conversation_host_name(conversation_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select t.name
  from public.conversation c
  join public.tenant t on t.id = c.tenant_id
  where c.id = conversation_host_name.conversation_id
    and (
      c.guest_id in (select private.current_guest_ids())
      or c.tenant_id in (select private.member_tenant_ids())
    );
$$;

comment on function public.conversation_host_name(uuid) is
  'The tenant name of a conversation for its guest or a member of its tenant, null otherwise; labels host messages in the guest chat (issue #51).';

revoke all on function public.conversation_host_name(uuid) from public, anon;
grant execute on function public.conversation_host_name(uuid) to authenticated;
