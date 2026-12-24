-- Online eval follow-ups (issue #146, D10):
--   1. an index on eval_score (judge, judge_version) for the sampler's per-judge check of the
--      current judge versions;
--   2. public.set_eval_consent locks the tenant row FOR NO KEY UPDATE instead of FOR UPDATE, so
--      inserts that reference the tenant (FOR KEY SHARE) do not wait for a revoke.

create index eval_score_judge_judge_version_idx on public.eval_score (judge, judge_version);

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
  -- LANDMINE: FOR NO KEY UPDATE conflicts with the FOR SHARE of private.eval_candidate_after_answer,
  -- so answers add no candidate between the count and the delete, but not with the FOR KEY SHARE
  -- of an insert referencing the tenant. FOR UPDATE would block those inserts for the whole revoke.
  perform 1 from public.tenant t where t.id = p_tenant_id for no key update;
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
  'Sets tenant.eval_consent; turning it off also deletes all the tenant''s eval_candidate rows in the same transaction (the tenant_eval_consent_off trigger, plus any leftover while consent was already off). Returns the tenant name, the new flag and the number of deleted candidates, or no row for an unknown tenant. Service role only (issues #106, #126, #146, D10).';

revoke all on function public.set_eval_consent(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_eval_consent(uuid, boolean) to service_role;
