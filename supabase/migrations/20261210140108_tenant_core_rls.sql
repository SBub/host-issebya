-- M0.1 Row Level Security for the tenant core (docs/design/multi-tenant.md D1, D4).
--
-- Member shape (D4):
--   tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
-- Owner shape: the same plus `and role = 'owner'`.
-- (select auth.uid()) is wrapped so Postgres evaluates it once per query, not once per row.
--
-- Every policy is `to authenticated`; there is no policy for anon, so anon reads 0 rows.
-- Every UPDATE policy has both `using` and `with check`, so a row can neither be targeted in
-- another tenant nor moved into one.

alter table public.tenant enable row level security;
alter table public.tenant_member enable row level security;
alter table public.property enable row level security;
alter table public.property_unit enable row level security;

-- Membership helpers ---------------------------------------------------------------------------
-- A policy on tenant_member that selects from tenant_member raises 42P17 (infinite recursion).
-- These security definer helpers read tenant_member without RLS, scoped to the caller.

create or replace function private.member_tenant_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select tenant_id from public.tenant_member where user_id = (select auth.uid());
$$;

create or replace function private.owner_tenant_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select tenant_id from public.tenant_member
  where user_id = (select auth.uid()) and role = 'owner';
$$;

revoke all on function private.member_tenant_ids() from public;
revoke all on function private.owner_tenant_ids() from public;

grant usage on schema private to authenticated;
grant execute on function private.member_tenant_ids() to authenticated;
grant execute on function private.owner_tenant_ids() to authenticated;
-- The CHECK on property.timezone runs as the inserting role.
grant execute on function private.is_iana_timezone(text) to authenticated;

-- tenant ---------------------------------------------------------------------------------------
-- No insert policy: tenants are created only through public.create_tenant().
-- No delete policy: deleting a tenant is an offboarding job for the service role.

create policy tenant_select_member on public.tenant
  for select to authenticated
  using (
    id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy tenant_update_owner on public.tenant
  for update to authenticated
  using (
    id in (
      select tenant_id from public.tenant_member
      where user_id = (select auth.uid()) and role = 'owner'
    )
  )
  with check (
    id in (
      select tenant_id from public.tenant_member
      where user_id = (select auth.uid()) and role = 'owner'
    )
  );

-- tenant_member --------------------------------------------------------------------------------
-- Members read their tenants' memberships; only owners insert, update or delete them.

create policy tenant_member_select_member on public.tenant_member
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

create policy tenant_member_insert_owner on public.tenant_member
  for insert to authenticated
  with check (tenant_id in (select private.owner_tenant_ids()));

create policy tenant_member_update_owner on public.tenant_member
  for update to authenticated
  using (tenant_id in (select private.owner_tenant_ids()))
  with check (tenant_id in (select private.owner_tenant_ids()));

create policy tenant_member_delete_owner on public.tenant_member
  for delete to authenticated
  using (tenant_id in (select private.owner_tenant_ids()));

-- property -------------------------------------------------------------------------------------
-- Members (owners and staff) read and update; only owners insert and delete.

create policy property_select_member on public.property
  for select to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy property_insert_owner on public.property
  for insert to authenticated
  with check (
    tenant_id in (
      select tenant_id from public.tenant_member
      where user_id = (select auth.uid()) and role = 'owner'
    )
  );

create policy property_update_member on public.property
  for update to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  )
  with check (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy property_delete_owner on public.property
  for delete to authenticated
  using (
    tenant_id in (
      select tenant_id from public.tenant_member
      where user_id = (select auth.uid()) and role = 'owner'
    )
  );

-- property_unit --------------------------------------------------------------------------------
-- Members (owners and staff) read and update; only owners insert and delete.

create policy property_unit_select_member on public.property_unit
  for select to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy property_unit_insert_owner on public.property_unit
  for insert to authenticated
  with check (
    tenant_id in (
      select tenant_id from public.tenant_member
      where user_id = (select auth.uid()) and role = 'owner'
    )
  );

create policy property_unit_update_member on public.property_unit
  for update to authenticated
  using (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  )
  with check (
    tenant_id in (select tenant_id from public.tenant_member where user_id = (select auth.uid()))
  );

create policy property_unit_delete_owner on public.property_unit
  for delete to authenticated
  using (
    tenant_id in (
      select tenant_id from public.tenant_member
      where user_id = (select auth.uid()) and role = 'owner'
    )
  );
