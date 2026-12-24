-- M3.3 Seasonal prices with a no-overlap constraint (issue #96, docs/design/multi-tenant.md D2 and
-- D5).
--
-- 1. btree_gist, so one exclusion constraint can compare the unit id (=) and the date range (&&).
-- 2. public.price_period: a nightly price for [start_date, end_date) of one unit. The exclusion
--    constraint price_period_no_overlap refuses two overlapping periods of one unit, also under
--    concurrent saves; back-to-back periods are allowed ('[)').
-- 3. RLS and privileges: members read, add, edit and delete their tenant's periods. No agent,
--    guest or anon policy: quote_stay is security definer and reads the table itself.
-- 4. public.quote_stay (same signature): each night at the price of the period containing it,
--    otherwise the unit's nightly price; each nightly row names the period that applied (period,
--    null for the base price). M4's booking copies the quoted nightly rows, so a later period
--    change never changes an existing booking (D2, price copied into the booking).

-- 1. Extension ---------------------------------------------------------------------------------

create extension if not exists btree_gist with schema extensions;

-- 2. price_period ------------------------------------------------------------------------------

create table public.price_period (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenant (id) on delete cascade,
  property_unit_id uuid not null,
  name text not null,
  start_date date not null,
  -- Exclusive: the first night at the base price (or the next period) again.
  end_date date not null,
  nightly_price_cents integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint price_period_name_check check (char_length(btrim(name)) between 1 and 100),
  constraint price_period_price_check check (nightly_price_cents >= 0),
  constraint price_period_end_after_start check (end_date > start_date),
  constraint price_period_unit_fkey foreign key (tenant_id, property_unit_id)
    references public.property_unit (tenant_id, id) on delete cascade,
  -- At most one period per night of a unit. '[)' lets one period end on the day the next starts.
  -- The web app matches this constraint name (23P01).
  constraint price_period_no_overlap exclude using gist (
    property_unit_id with =,
    daterange(start_date, end_date, '[)') with &&
  )
);

-- The GiST index of price_period_no_overlap serves the per-unit lookup by date.
create index price_period_tenant_id_idx on public.price_period (tenant_id);

create trigger price_period_updated_at
  before update on public.price_period
  for each row execute procedure extensions.moddatetime (updated_at);

create trigger price_period_tenant_id_immutable
  before update of tenant_id on public.price_period
  for each row execute function private.prevent_tenant_id_change();

comment on table public.price_period is
  'A seasonal nightly price of a unit for [start_date, end_date), in integer cents. price_period_no_overlap (EXCLUDE USING gist) refuses two overlapping periods of one unit; back-to-back periods are allowed. Members read, add, edit and delete; quote_stay reads it for the agent (issue #96, D2, D5).';

-- 3. RLS and privileges ------------------------------------------------------------------------

alter table public.price_period enable row level security;

create policy price_period_select_member on public.price_period
  for select to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

create policy price_period_insert_member on public.price_period
  for insert to authenticated
  with check (tenant_id in (select private.member_tenant_ids()));

create policy price_period_update_member on public.price_period
  for update to authenticated
  using (tenant_id in (select private.member_tenant_ids()))
  with check (tenant_id in (select private.member_tenant_ids()));

create policy price_period_delete_member on public.price_period
  for delete to authenticated
  using (tenant_id in (select private.member_tenant_ids()));

-- A period never moves to another unit: property_unit_id is not updatable (delete and re-add).
revoke all on table public.price_period from anon, authenticated;
grant select, delete on table public.price_period to authenticated;
grant insert (tenant_id, property_unit_id, name, start_date, end_date, nightly_price_cents)
  on public.price_period to authenticated;
grant update (name, start_date, end_date, nightly_price_cents)
  on public.price_period to authenticated;

-- 4. quote_stay with seasonal prices -----------------------------------------------------------

-- At most one period contains a night (price_period_no_overlap), so the left join keeps one row
-- per night. coalesce falls back to the base price only when no period matched, never on 0.
create or replace function public.quote_stay(
  unit_id uuid,
  check_in date,
  check_out date,
  guests integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_error text;
  v_unit record;
  v_nightly jsonb;
  v_nights integer;
  v_total bigint;
begin
  perform private.assert_unit_calendar_access(quote_stay.unit_id);

  v_error := private.stay_error(quote_stay.unit_id, quote_stay.check_in, quote_stay.check_out);
  if v_error is not null then
    return pg_catalog.jsonb_build_object('error', v_error);
  end if;

  select pu.max_guests, pu.nightly_price_cents, pu.currency
    into v_unit
    from public.property_unit pu
    where pu.id = quote_stay.unit_id;

  if quote_stay.guests is null or quote_stay.guests < 1 then
    return pg_catalog.jsonb_build_object('error', 'invalid_guests');
  end if;
  if quote_stay.guests > v_unit.max_guests then
    return pg_catalog.jsonb_build_object('error', 'too_many_guests');
  end if;

  select
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'date', n.day,
          'price_cents', coalesce(pp.nightly_price_cents, v_unit.nightly_price_cents),
          'period', pp.name
        )
        order by n.day
      ),
      count(*)::integer,
      sum(coalesce(pp.nightly_price_cents, v_unit.nightly_price_cents)::bigint)::bigint
    into v_nightly, v_nights, v_total
    from pg_catalog.generate_series(0, quote_stay.check_out - quote_stay.check_in - 1) as g (i)
    cross join lateral (select quote_stay.check_in + g.i as day) as n
    left join public.price_period pp
      on pp.property_unit_id = quote_stay.unit_id
     and pp.start_date <= n.day
     and pp.end_date > n.day;

  return pg_catalog.jsonb_build_object(
    'nights', v_nights,
    'nightly', v_nightly,
    'total_cents', v_total,
    'currency', v_unit.currency
  );
end;
$$;

comment on function public.quote_stay(uuid, date, date, integer) is
  'The price of a stay [check_in, check_out) in integer cents: {nights, nightly [{date, price_cents, period}], total_cents, currency}, or {error}: invalid_dates, check_out_not_after_check_in, in_the_past, too_far_ahead, then invalid_guests (below 1) and too_many_guests (above max_guests). Each night is priced by the price_period containing it (period is its name), otherwise at the unit''s nightly price (period null). A quote is not a booking. Members of the unit''s tenant and the agent token of a conversation on the unit; 42501 for anyone else and for an unknown unit (issues #95, #96, D5).';

revoke all on function public.quote_stay(uuid, date, date, integer)
  from public, anon, authenticated;
grant execute on function public.quote_stay(uuid, date, date, integer) to authenticated;
