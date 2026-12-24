-- M0.1 public.create_tenant(name): the only way an authenticated user creates a tenant.
--
-- Inserts the tenant and the caller as its owner in the caller's single statement, so a failure
-- in either insert leaves nothing behind. security definer because public.tenant has no insert
-- policy and the first membership cannot satisfy the owner-only insert policy on tenant_member.

create or replace function public.create_tenant(name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_tenant uuid;
begin
  if v_user is null then
    raise exception 'create_tenant requires an authenticated user' using errcode = '42501';
  end if;

  insert into public.tenant (name) values (create_tenant.name) returning id into v_tenant;

  insert into public.tenant_member (tenant_id, user_id, role) values (v_tenant, v_user, 'owner');

  return v_tenant;
end;
$$;

revoke all on function public.create_tenant(text) from public, anon;
grant execute on function public.create_tenant(text) to authenticated;
