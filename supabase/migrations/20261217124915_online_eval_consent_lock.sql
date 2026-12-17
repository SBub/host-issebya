-- Online eval consent follow-ups (issue #126, D10):
--   1. private.eval_candidate_after_answer reads tenant.eval_consent with FOR SHARE, so a host
--      answer and a consent revoke on the same tenant serialize on the tenant row;
--   2. the tenant_eval_consent_off trigger deletes the tenant's eval_candidate rows whenever
--      eval_consent turns from true to false, by any path (public.set_eval_consent or a plain
--      update); public.set_eval_consent still reports the number of deleted candidates.

create or replace function private.eval_candidate_after_answer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_consent boolean;
  v_answer text;
  v_guest_message text;
  v_unit_id uuid;
begin
  -- LANDMINE: FOR SHARE conflicts with the row lock of a consent revoke on the same tenant, so
  -- a candidate is never stored by an answer whose consent read predates a committed revoke.
  select t.eval_consent into v_consent
  from public.tenant t
  where t.id = new.tenant_id
  for share;
  if not coalesce(v_consent, false) then
    return null;
  end if;

  select m.content into v_answer
  from public.message m
  where m.tenant_id = new.tenant_id
    and m.conversation_id = new.conversation_id
    and m.role = 'host'
    and m.reply_to_message_id = new.message_id
  order by m.created_at desc, m.id desc
  limit 1;
  if v_answer is null then
    return null;
  end if;

  select m.content into v_guest_message
  from public.message m
  where m.tenant_id = new.tenant_id
    and m.conversation_id = new.conversation_id
    and m.id = new.message_id;

  select c.property_unit_id into v_unit_id
  from public.conversation c
  where c.tenant_id = new.tenant_id and c.id = new.conversation_id;

  -- A candidate can never fail the host's answer transaction.
  begin
    insert into public.eval_candidate (
      tenant_id, unanswered_question_id, property_unit_id, question, guest_message, answer
    )
    values (
      new.tenant_id,
      new.id,
      v_unit_id,
      left(private.redact_contact_details(new.question), 2000),
      left(private.redact_contact_details(v_guest_message), 8000),
      left(private.redact_contact_details(v_answer), 8000)
    )
    on conflict on constraint eval_candidate_unanswered_question_id_key do nothing;
  exception when others then
    raise warning 'eval_candidate for question % not stored: %', new.id, sqlerrm;
  end;

  return null;
end;
$$;

revoke all on function private.eval_candidate_after_answer() from public;

create function private.eval_candidate_delete_on_consent_off()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.eval_candidate c where c.tenant_id = new.id;
  return null;
end;
$$;

revoke all on function private.eval_candidate_delete_on_consent_off() from public;

create trigger tenant_eval_consent_off
  after update of eval_consent on public.tenant
  for each row
  when (old.eval_consent and not new.eval_consent)
  execute function private.eval_candidate_delete_on_consent_off();

create or replace function public.set_eval_consent(p_tenant_id uuid, p_consent boolean)
returns table (name text, eval_consent boolean, deleted_candidates integer)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_name text;
  v_consent boolean;
  v_deleted integer := 0;
begin
  -- The row lock keeps answers from adding candidates between the count and the delete.
  perform 1 from public.tenant t where t.id = p_tenant_id for update;
  if not found then
    return;
  end if;

  if not p_consent then
    select count(*)::integer into v_deleted
    from public.eval_candidate c
    where c.tenant_id = p_tenant_id;
  end if;

  update public.tenant t
    set eval_consent = p_consent
    where t.id = p_tenant_id
    returning t.name, t.eval_consent into v_name, v_consent;

  if not p_consent then
    delete from public.eval_candidate c where c.tenant_id = p_tenant_id;
  end if;

  name := v_name;
  eval_consent := v_consent;
  deleted_candidates := v_deleted;
  return next;
end;
$$;

comment on function public.set_eval_consent(uuid, boolean) is
  'Sets tenant.eval_consent; turning it off also deletes all the tenant''s eval_candidate rows in the same transaction (the tenant_eval_consent_off trigger, plus any leftover while consent was already off). Returns the tenant name, the new flag and the number of deleted candidates, or no row for an unknown tenant. Service role only (issues #106, #126, D10).';

revoke all on function public.set_eval_consent(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_eval_consent(uuid, boolean) to service_role;
