-- Online eval follow-ups (issue #106, D8, D10):
--   1. a partial index on llm_call for the global eval judge spend of public.eval_budget_today;
--   2. public.set_eval_consent: sets tenant.eval_consent and, when consent is revoked, deletes the
--      tenant's eval_candidate rows in the same transaction.

-- Serves public.eval_budget_today (sum of eval_judge cost over one day, across all tenants).
create index llm_call_eval_judge_started_at_idx on public.llm_call (started_at)
  where purpose = 'eval_judge';

create function public.set_eval_consent(p_tenant_id uuid, p_consent boolean)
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
  update public.tenant t
    set eval_consent = p_consent
    where t.id = p_tenant_id
    returning t.name, t.eval_consent into v_name, v_consent;
  if not found then
    return;
  end if;

  if not p_consent then
    delete from public.eval_candidate c where c.tenant_id = p_tenant_id;
    get diagnostics v_deleted = row_count;
  end if;

  name := v_name;
  eval_consent := v_consent;
  deleted_candidates := v_deleted;
  return next;
end;
$$;

comment on function public.set_eval_consent(uuid, boolean) is
  'Sets tenant.eval_consent; turning it off also deletes all the tenant''s eval_candidate rows in the same transaction. Returns the tenant name, the new flag and the number of deleted candidates, or no row for an unknown tenant. Service role only (issue #106, D10).';

revoke all on function public.set_eval_consent(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_eval_consent(uuid, boolean) to service_role;
