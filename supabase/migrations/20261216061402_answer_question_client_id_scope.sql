-- M2.1 nits (issue #66, items 1 and 2; docs/design/multi-tenant.md D3, D9).
--
-- public.answer_unanswered_question identifies "the same submit" by conversation,
-- client_message_id, host role and the question's guest message:
-- 1. the lookup after the insert now also requires role = 'host', like the two lookups before it,
--    so it never returns a guest or assistant message that holds the same client_message_id;
-- 2. all three lookups require reply_to_message_id = the question's guest message, so a
--    client_message_id that answered another question of the same conversation no longer
--    returns that question's result while this one stays open.
-- When the insert hits the conversation's (conversation_id, client_message_id) UNIQUE on any
-- other message, the call is refused with 23505 before the status update and the FAQ insert, so
-- the question stays open and nothing is written.
-- Same signature, body otherwise unchanged (copied from 20261215193307). No grant, policy or
-- trigger change.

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

  -- A sequential double submit returns the first result and changes nothing. It counts only when
  -- the stored host message replies to this question's guest message.
  select m.id into v_message_id
  from public.message m
  where m.conversation_id = v_question.conversation_id
    and m.client_message_id = answer_unanswered_question.client_message_id
    and m.role = 'host'
    and m.reply_to_message_id = v_question.message_id;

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
      and m.role = 'host'
      and m.reply_to_message_id = v_question.message_id;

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
        and m.client_message_id = answer_unanswered_question.client_message_id
        and m.role = 'host'
        and m.reply_to_message_id = v_question.message_id;

      -- The insert hit the conversation's (conversation_id, client_message_id) UNIQUE on a message
      -- that is not this question's host reply. Raised before any write, so nothing changes.
      if v_message_id is null then
        raise exception 'the client_message_id is already used by another message'
          using errcode = '23505';
      end if;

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
  'A host answers an open question in one transaction: checks the answer (1 to 4000 characters, else 22023), locks the question, inserts the host message once per client_message_id, closes the question once and, when asked, saves one FAQ (title falls back to the question cut to 200 characters). A double submit, also one that waited on the lock, returns the first result; a repeat counts only for this question''s host reply, and a client_message_id already used by another message is refused with 23505. A teammate who lost gets already_answered. Security invoker (issues #51, #58, #66, D3, D9).';

revoke all on function public.answer_unanswered_question(uuid, text, uuid, boolean, text, text, uuid)
  from public, anon;
grant execute on function public.answer_unanswered_question(uuid, text, uuid, boolean, text, text, uuid)
  to authenticated;
