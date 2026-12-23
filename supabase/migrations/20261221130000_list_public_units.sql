-- The home page's listing grid: every unit page that get_public_unit serves, with the fields a
-- card shows and the cover photo's storage path. Public fields only, never tenant_id. The joins
-- must stay in step with get_public_unit (a unit is listed exactly when its page is public).

create function public.list_public_units()
returns table (
  id uuid,
  name text,
  property_name text,
  type text,
  max_guests integer,
  nightly_price_cents integer,
  currency text,
  has_seasonal_prices boolean,
  cover_storage_path text
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    pu.id,
    pu.name,
    p.name,
    pu.type,
    pu.max_guests,
    pu.nightly_price_cents,
    pu.currency,
    exists (
      select 1
      from public.price_period pp
      where pp.property_unit_id = pu.id
        and pp.end_date > (pg_catalog.now() at time zone p.timezone)::date
    ),
    (
      select ph.storage_path
      from public.unit_photo ph
      where ph.tenant_id = pu.tenant_id and ph.property_unit_id = pu.id
      order by ph.position
      limit 1
    )
  from public.property_unit pu
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  join public.tenant t on t.id = pu.tenant_id
  order by p.name, pu.name, pu.id
  limit 200;
$$;

comment on function public.list_public_units() is
  'The public listing grid of the home page: id, name, property_name, type, max_guests, nightly_price_cents, currency, has_seasonal_prices and the cover photo path (position 0), at most 200, never tenant_id. Anyone may call it.';

revoke all on function public.list_public_units() from public;
grant execute on function public.list_public_units() to anon, authenticated;
