-- M3.2 availability and quote follow-ups (issue #114, docs/design/multi-tenant.md D5 and D7).
--
-- 1. private.unit_busy_runs: the unit's merged busy runs that overlap a stay, unclipped, so the
--    end of each run is the real first free day. public.check_availability reads its overlapping
--    list from it.
-- 2. private.unit_busy_ranges_raw filters on the plain columns (start_date < p_to and
--    end_date > p_from), so the (property_unit_id, start_date) btree serves the whole predicate.
--    Same semantics, still clipped to the window.
-- 3. public.get_public_unit also returns the property's time zone and whether the unit has
--    calendar feeds, so the public unit page computes today in the property's zone and can tell
--    "no feeds" from "a feed never succeeded".
--
-- Every public signature stays (quote_stay untouched); get_public_unit only gains two columns.

-- 1. Unclipped busy runs -----------------------------------------------------------------------

-- Internal only: no access check. Merges every blocked_date row of the unit (read through the
-- property_unit_id prefix of blocked_date_unit_start_idx), so a chain of adjacent blocks that
-- continues past the stay is one run; then keeps the runs overlapping [p_from, p_to), unclipped.
-- end_date is the first free day. M4 adds the booking rows with status hold or confirmed here too.
create function private.unit_busy_runs(p_unit_id uuid, p_from date, p_to date)
returns table (start_date date, end_date date)
language sql
stable
security definer
set search_path = ''
as $$
  with merged as (
    select pg_catalog.unnest(
      pg_catalog.range_agg(pg_catalog.daterange(b.start_date, b.end_date, '[)'))
    ) as r
    from public.blocked_date b
    where b.property_unit_id = p_unit_id
  )
  select pg_catalog.lower(m.r), pg_catalog.upper(m.r)
  from merged m
  where m.r && pg_catalog.daterange(p_from, p_to, '[)')
  order by pg_catalog.lower(m.r);
$$;

comment on function private.unit_busy_runs(uuid, date, date) is
  'The merged busy runs [start_date, end_date) of a unit that overlap [p_from, p_to), unclipped: end_date is the first free day. Every row of the unit is merged, so adjacent blocks past the window form one run. No access check; internal only (issue #114).';

revoke all on function private.unit_busy_runs(uuid, date, date) from public, anon, authenticated;

create or replace function public.check_availability(unit_id uuid, check_in date, check_out date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_error text;
  v_overlapping jsonb;
  v_sync record;
begin
  perform private.assert_unit_calendar_access(check_availability.unit_id);

  v_error := private.stay_error(
    check_availability.unit_id, check_availability.check_in, check_availability.check_out
  );
  if v_error is not null then
    return pg_catalog.jsonb_build_object('error', v_error);
  end if;

  select coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('start_date', r.start_date, 'end_date', r.end_date)
        order by r.start_date
      ),
      '[]'::jsonb
    )
    into v_overlapping
    from private.unit_busy_runs(
      check_availability.unit_id, check_availability.check_in, check_availability.check_out
    ) r;

  select s.synced_at, s.feed_count
    into v_sync
    from private.unit_calendar_sync(check_availability.unit_id) s;

  return pg_catalog.jsonb_build_object(
    'available', pg_catalog.jsonb_array_length(v_overlapping) = 0,
    'overlapping', v_overlapping,
    'calendar_synced_at', v_sync.synced_at,
    'feed_count', v_sync.feed_count
  );
end;
$$;

comment on function public.check_availability(uuid, date, date) is
  'Whether a stay [check_in, check_out) is free: {available, overlapping [{start_date, end_date}] (unclipped merged busy runs whose end_date is the first free day), calendar_synced_at (oldest feed success, null while a feed never succeeded or without feeds), feed_count}, or {error}: invalid_dates, check_out_not_after_check_in, in_the_past, too_far_ahead (dates in the property''s time zone). Members of the unit''s tenant and the agent token of a conversation on the unit; 42501 for anyone else and for an unknown unit (issues #95, #114, D5, D7).';

revoke all on function public.check_availability(uuid, date, date)
  from public, anon, authenticated;
grant execute on function public.check_availability(uuid, date, date) to authenticated;

-- 2. Index-friendly overlap predicate ----------------------------------------------------------

-- Internal only: no access check. Overlapping and adjacent ranges merge (range_agg merges
-- adjacent '[)' ranges); each merged range is clipped to the window. The overlap is written on the
-- plain columns (start_date < p_to and end_date > p_from, the same as the '[)' daterange overlap)
-- so blocked_date_unit_start_idx (property_unit_id, start_date) serves start_date < p_to. M4's
-- booking read uses the same predicate with its own (property_unit_id, start_date) btree.
create or replace function private.unit_busy_ranges_raw(p_unit_id uuid, p_from date, p_to date)
returns table (start_date date, end_date date)
language sql
stable
security definer
set search_path = ''
as $$
  with merged as (
    select pg_catalog.unnest(
      pg_catalog.range_agg(pg_catalog.daterange(b.start_date, b.end_date, '[)'))
    ) as r
    from public.blocked_date b
    where b.property_unit_id = p_unit_id
      and b.start_date < p_to
      and b.end_date > p_from
  ),
  clipped as (
    select m.r * pg_catalog.daterange(p_from, p_to, '[)') as r
    from merged m
  )
  select pg_catalog.lower(c.r), pg_catalog.upper(c.r)
  from clipped c
  where not pg_catalog.isempty(c.r)
  order by pg_catalog.lower(c.r);
$$;

revoke all on function private.unit_busy_ranges_raw(uuid, date, date)
  from public, anon, authenticated;

-- 3. get_public_unit gains timezone and has_calendar_feeds -------------------------------------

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
  has_calendar_feeds boolean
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
    exists (select 1 from public.ical_feed f where f.property_unit_id = pu.id)
  from public.property_unit pu
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  join public.tenant t on t.id = pu.tenant_id
  where pu.id = get_public_unit.unit_id;
$$;

comment on function public.get_public_unit(uuid) is
  'The public fields of a unit page, selected by a fixed column list: ids, names, chat_available, the public listing fields, the property''s IANA time zone and has_calendar_feeds (whether the unit has any calendar feed: one boolean, never a feed URL or id). Never the iCal token, hashes, embeddings, tenant_id or the cancellation policy. Anyone may call it (issues #26, #114).';

revoke all on function public.get_public_unit(uuid) from public;
grant execute on function public.get_public_unit(uuid) to anon, authenticated;
