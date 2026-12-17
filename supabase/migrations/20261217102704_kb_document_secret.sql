-- kb_document.secret (issue #130): the host marks an entry as holding codes, passwords or other
-- access details. The agent derives each unit's secret values from such entries and never sends
-- one unit's values to a guest of another unit (an output check before the reply is saved).
--
-- 1. The column, not null, default false.
-- 2. Column grants: members (authenticated) may insert and update it; RLS policies are unchanged,
--    so only members of the entry's tenant can.
-- 3. kb_document_before_write: the tenant token still may change only embedding and
--    embedded_hash, so secret joins its forbidden list. The rest of the function is unchanged.

-- 1. Column ------------------------------------------------------------------------------------

alter table public.kb_document add column secret boolean not null default false;

comment on column public.kb_document.secret is 'Set by the host: the entry holds codes, passwords or other access details. The agent never sends one unit''s values from such entries to a guest of another unit (issue #130).';

-- 2. Column grants -----------------------------------------------------------------------------

grant insert (secret), update (secret) on public.kb_document to authenticated;

-- 3. Write guard -------------------------------------------------------------------------------

create or replace function private.kb_document_before_write()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_embedding_changed boolean;
  v_tenant_token boolean;
begin
  new.content_hash := private.kb_document_content_hash(new.title, new.body);

  if tg_op <> 'UPDATE' then
    return new;
  end if;

  -- Compared as text: vector's = operator lives in extensions, outside the empty search_path.
  v_embedding_changed := new.embedding::text is distinct from old.embedding::text
    or new.embedded_hash is distinct from old.embedded_hash;

  if current_user = 'authenticated' then
    v_tenant_token := (select private.agent_tenant_id()) is not null
      and (select private.agent_conversation_id()) is null;

    if v_tenant_token then
      if new.title is distinct from old.title
        or new.body is distinct from old.body
        or new.kind is distinct from old.kind
        or new.property_id is distinct from old.property_id
        or new.property_unit_id is distinct from old.property_unit_id
        or new.source_unanswered_question_id is distinct from old.source_unanswered_question_id
        or new.secret is distinct from old.secret
      then
        raise exception 'the tenant token may change only embedding and embedded_hash'
          using errcode = '42501';
      end if;
    elsif v_embedding_changed then
      raise exception 'only the tenant token may change embedding and embedded_hash'
        using errcode = '42501';
    end if;
  end if;

  if v_embedding_changed
    and new.title is not distinct from old.title
    and new.body is not distinct from old.body
  then
    new.updated_at := old.updated_at;
  end if;

  return new;
end;
$$;

revoke all on function private.kb_document_before_write() from public;
