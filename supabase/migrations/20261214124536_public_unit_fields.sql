-- M1.1 public unit fields (issue #26; docs/design/multi-tenant.md section 9).
--
-- get_public_unit returns the public listing fields shown on /stay/[unitId], selected by an
-- explicit, fixed column list (never pu.*). It must never return ical_export_token,
-- content_hash, embedded_hash, embedding, tenant_id or the cancellation policy (M4).

-- The return type changes, so create or replace is not enough.
drop function public.get_public_unit(uuid);

create function public.get_public_unit(unit_id uuid)
returns table (
  id uuid,
  name text,
  property_id uuid,
  property_name text,
  chat_available boolean,
  type text,
  description text,
  max_guests integer,
  nightly_price_cents integer,
  currency text,
  check_in_time time,
  check_out_time time,
  amenities text[],
  house_rules text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    pu.id,
    pu.name,
    p.id,
    p.name,
    pu.chat_enabled and t.plan <> 'free',
    pu.type,
    pu.description,
    pu.max_guests,
    pu.nightly_price_cents,
    pu.currency,
    pu.check_in_time,
    pu.check_out_time,
    pu.amenities,
    pu.house_rules
  from public.property_unit pu
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  join public.tenant t on t.id = pu.tenant_id
  where pu.id = get_public_unit.unit_id;
$$;

revoke all on function public.get_public_unit(uuid) from public;
grant execute on function public.get_public_unit(uuid) to anon, authenticated;
