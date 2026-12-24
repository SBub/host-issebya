-- M0.1b tenant core invariants (docs/design/multi-tenant.md D1, D4, D8; issue #6).
--
-- 1. Billing columns. RLS limits rows, not columns, and Supabase grants table-wide UPDATE on
--    public tables to authenticated. Owners may update only `name`; `plan` (the AI reply limit,
--    D8) and `stripe_account_id` are written only by the service role (billing jobs).
-- 2. Immutable tenant_id. UPDATE policies check the old and the new row separately, so a member of
--    two tenants could move a row between them. A BEFORE trigger refuses any change of tenant_id,
--    for every role. It raises 42501, the same code RLS uses for a row moved into another tenant.
-- 3. At least one owner. A count across rows cannot be a CHECK constraint. An AFTER row trigger
--    on tenant_member refuses any UPDATE or DELETE that leaves an existing tenant with no owner.
--    Deleting the tenant itself still cascades to its memberships.

-- 1. Billing columns ---------------------------------------------------------------------------
-- Any future owner-editable column of tenant needs its own `grant update (<column>)`.

revoke update on table public.tenant from anon, authenticated;
grant update (name) on table public.tenant to authenticated;

-- 2. Immutable tenant_id -----------------------------------------------------------------------

create or replace function private.prevent_tenant_id_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.tenant_id is distinct from old.tenant_id then
    raise exception 'tenant_id is immutable' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function private.prevent_tenant_id_change() from public;

create trigger tenant_member_tenant_id_immutable
  before update of tenant_id on public.tenant_member
  for each row execute function private.prevent_tenant_id_change();

create trigger property_tenant_id_immutable
  before update of tenant_id on public.property
  for each row execute function private.prevent_tenant_id_change();

create trigger property_unit_tenant_id_immutable
  before update of tenant_id on public.property_unit
  for each row execute function private.prevent_tenant_id_change();

-- 3. At least one owner ------------------------------------------------------------------------
-- Security definer: as invoker, RLS would hide the rows being counted (an owner who deletes their
-- own membership no longer sees the tenant) and the count would wrongly read zero.
-- AFTER row triggers fire at the end of the statement and see all of its changes, so a statement
-- that demotes or deletes every owner at once is refused too.
-- Locking the tenant row serialises concurrent demotions within one tenant. When the tenant row
-- is gone, the delete is the cascade from deleting the tenant (offboarding), which is allowed.

create or replace function private.ensure_tenant_has_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.tenant where id = old.tenant_id for update;
  if not found then
    return null;
  end if;

  if not exists (
    select 1 from public.tenant_member
    where tenant_id = old.tenant_id and role = 'owner'
  ) then
    raise exception 'a tenant must keep at least one owner' using errcode = '23514';
  end if;

  return null;
end;
$$;

revoke all on function private.ensure_tenant_has_owner() from public;

create trigger tenant_member_keep_one_owner
  after update or delete on public.tenant_member
  for each row when (old.role = 'owner')
  execute function private.ensure_tenant_has_owner();
