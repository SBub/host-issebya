-- M2.1 review follow-ups (issue #58, items 2, 3 and 4; docs/design/multi-tenant.md D3, D9).
--
-- 1. private.unanswered_question_before_write: for authenticated callers a question becomes
--    answered only when a host message in its conversation replies to its guest message. A bare
--    PostgREST update to answered (allowed by the status column grant) is refused with 23514, so
--    no question leaves the inbox without a reply. Dismiss is unchanged: still a direct update,
--    open to dismissed only, answered_by and answered_at set by this trigger.
-- 2. public.answer_unanswered_question:
--    - the answer must be 1 to 4000 characters after btrim, else 22023 (the form's limit, now
--      enforced by the database);
--    - the FAQ title fallback is the question cut to 200 characters, so it never breaks the
--      kb_document title check and loses the answer;
--    - the question row is locked before anything is written and the double-submit lookup by
--      client_message_id runs again after the lock: a second call that waited on the first one's
--      lock now returns the first result instead of already_answered;
--    - the host message is inserted before the status update, so the trigger rule of 1 passes.
--      Safe only because the row lock and the status check come first.
-- No grant or policy change: update (status) stays, the invoker function and select for update
-- need it; answered_by and answered_at stay ungranted.

-- 1. Status trigger ----------------------------------------------------------------------------
-- Security invoker as before: the message reads run under the caller's RLS. service_role and
-- postgres (foreign key actions, migrations, tests) only get the status rules.

create or replace function private.unanswered_question_before_write()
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
    -- Answered means a host replied; answer_unanswered_question inserts that reply first.
    if new.status = 'answered' and current_user = 'authenticated' and not exists (
      select 1 from public.message m
      where m.tenant_id = old.tenant_id
        and m.conversation_id = old.conversation_id
        and m.reply_to_message_id = old.message_id
        and m.role = 'host'
    ) then
      raise exception 'a question is answered by a host message; use answer_unanswered_question'
        using errcode = '23514';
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

comment on function private.unanswered_question_before_write() is
  'Status rules of unanswered_question: only the status changes, open to answered or dismissed once, answered_by and answered_at set here; for authenticated callers answered requires a host message replying to the guest message (issues #51, #58).';

-- 2. answer_unanswered_question ----------------------------------------------------------------
-- Security invoker: unanswered_question_update_member, message_insert_host, the reply trigger,
-- kb_document_insert_member and the kb write guard all apply. Any error rolls the whole call back.
-- Order: check the answer, read the question, look up the host message, lock the question row,
-- look up the host message again (a double submit that waited on the lock), check status = 'open'
-- (a teammate who lost gets already_answered), insert the host message, close the question, save
-- the FAQ.

create or replace function public.answer_unanswered_question(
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
  v_answer text;
  v_question public.unanswered_question;
  v_status text;
  v_conversation public.conversation;
  v_message_id uuid;
  v_kb public.kb_document;
begin
  if (select auth.uid()) is null then
    raise exception 'answer_unanswered_question requires a logged-in user' using errcode = '42501';
  end if;

  v_answer := btrim(answer_unanswered_question.answer);
  if v_answer is null or char_length(v_answer) not between 1 and 4000 then
    raise exception 'the answer must be 1 to 4000 characters' using errcode = '22023';
  end if;

  -- RLS: only a member of the question's tenant sees it.
  select * into v_question
  from public.unanswered_question q
  where q.id = answer_unanswered_question.question_id;
  if not found then
    raise exception 'question not found' using errcode = '42501';
  end if;

  -- A sequential double submit returns the first result and changes nothing.
  select m.id into v_message_id
  from public.message m
  where m.conversation_id = v_question.conversation_id
    and m.client_message_id = answer_unanswered_question.client_message_id
    and m.role = 'host';

  if v_message_id is null then
    -- Under read committed a call that waits here sees the latest committed row afterwards.
    select q.status into v_status
    from public.unanswered_question q
    where q.id = v_question.id
    for update;

    -- A concurrent double submit: the first call committed while this one waited.
    select m.id into v_message_id
    from public.message m
    where m.conversation_id = v_question.conversation_id
      and m.client_message_id = answer_unanswered_question.client_message_id
      and m.role = 'host';

    if v_message_id is null then
      if v_status is distinct from 'open' then
        return jsonb_build_object('status', 'already_answered');
      end if;

      insert into public.message (
        tenant_id, conversation_id, role, content, client_message_id, reply_to_message_id
      )
      values (
        v_question.tenant_id,
        v_question.conversation_id,
        'host',
        v_answer,
        answer_unanswered_question.client_message_id,
        v_question.message_id
      )
      on conflict on constraint message_conversation_id_client_message_id_key do nothing;

      select m.id into v_message_id
      from public.message m
      where m.conversation_id = v_question.conversation_id
        and m.client_message_id = answer_unanswered_question.client_message_id;

      -- The trigger finds the host message inserted above.
      update public.unanswered_question q
        set status = 'answered'
        where q.id = v_question.id;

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
          btrim(coalesce(
            answer_unanswered_question.faq_title, left(btrim(v_question.question), 200)
          )),
          btrim(coalesce(answer_unanswered_question.faq_body, v_answer)),
          v_question.id
        )
        on conflict on constraint kb_document_source_unanswered_question_id_key do nothing;
      end if;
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
  'A host answers an open question in one transaction: checks the answer (1 to 4000 characters, else 22023), locks the question, inserts the host message once per client_message_id, closes the question once and, when asked, saves one FAQ (title falls back to the question cut to 200 characters). A double submit, also one that waited on the lock, returns the first result; a teammate who lost gets already_answered. Security invoker (issues #51, #58, D3, D9).';

revoke all on function public.answer_unanswered_question(uuid, text, uuid, boolean, text, text, uuid)
  from public, anon;
grant execute on function public.answer_unanswered_question(uuid, text, uuid, boolean, text, text, uuid)
  to authenticated;
