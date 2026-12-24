-- Seasonal price follow-ups (issue #127).
--
-- get_public_unit also returns has_seasonal_prices: whether the unit has a seasonal price that
-- has not ended yet in the property's time zone, so the guest page can say "from <base price>".
-- One boolean only, never a period name, date or price. Every other column stays as it was.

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
  house_rules text,
  timezone text,
  has_calendar_feeds boolean,
  has_seasonal_prices boolean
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
    pu.house_rules,
    p.timezone,
    exists (select 1 from public.ical_feed f where f.property_unit_id = pu.id),
    exists (
      select 1
      from public.price_period pp
      where pp.property_unit_id = pu.id
        and pp.end_date > (pg_catalog.now() at time zone p.timezone)::date
    )
  from public.property_unit pu
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  join public.tenant t on t.id = pu.tenant_id
  where pu.id = get_public_unit.unit_id;
$$;

comment on function public.get_public_unit(uuid) is
  'The public fields of a unit page, selected by a fixed column list: ids, names, chat_available, the public listing fields, the property''s IANA time zone, has_calendar_feeds (whether the unit has any calendar feed: one boolean, never a feed URL or id) and has_seasonal_prices (whether the unit has a seasonal price that has not ended in the property''s time zone: one boolean, never a period name, date or price). Never the iCal token, hashes, embeddings, tenant_id or the cancellation policy. Anyone may call it (issues #26, #114, #127).';

revoke all on function public.get_public_unit(uuid) from public;
grant execute on function public.get_public_unit(uuid) to anon, authenticated;
