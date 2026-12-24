-- M3.2 Availability and quote (issue #95, docs/design/multi-tenant.md D5 and D7).
--
-- 1. Private helpers: the calendar access rule (a member of the unit's tenant, or an agent token
--    whose conversation is on the unit), the merged busy ranges of a unit, the property's local
--    today, the error of a requested stay and the calendar sync health of a unit.
-- 2. public.unit_busy_ranges, public.check_availability and public.quote_stay for members and the
--    conversation's agent token. A caller without access gets 42501, also for a unit that does not
--    exist, so another tenant's unit is never revealed. Errors of the requested stay come back as
--    {"error": "<code>"} so the agent can turn them into a sentence.
-- 3. public.public_busy_days and public.public_calendar_synced_at for the public unit page (anon):
--    dates and one timestamp only, never an id, a source or a UID.
--
-- Every range is daterange(start, end, '[)'): the check-out day is free, so a check-out and the
-- next check-in on the same day never overlap. Prices are integer cents; no float anywhere.

-- 1. Private helpers ---------------------------------------------------------------------------

create function private.can_read_unit_calendar(p_unit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.property_unit pu
    where pu.id = p_unit_id
      and (
        pu.tenant_id in (select private.member_tenant_ids())
        or exists (
          select 1
          from public.conversation c
          where c.id = (select private.agent_conversation_id())
            and c.tenant_id = (select private.agent_tenant_id())
            and c.property_unit_id = p_unit_id
            and c.tenant_id = pu.tenant_id
        )
      )
  );
$$;

comment on function private.can_read_unit_calendar(uuid) is
  'True for a member of the unit''s tenant and for an agent token whose conversation is on this unit. False for a tenant token without a conversation, a guest, a stranger and a unit that does not exist (issue #95).';

revoke all on function private.can_read_unit_calendar(uuid) from public, anon, authenticated;

create function private.assert_unit_calendar_access(p_unit_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.can_read_unit_calendar(p_unit_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
end;
$$;

revoke all on function private.assert_unit_calendar_access(uuid) from public, anon, authenticated;

-- Internal only: no access check. Overlapping and adjacent ranges merge (range_agg merges
-- adjacent '[)' ranges); each merged range is clipped to the window. M4 adds the booking rows with
-- status hold or confirmed to the same range_agg (D7: two sources read together, never copied).
create function private.unit_busy_ranges_raw(p_unit_id uuid, p_from date, p_to date)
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
      and pg_catalog.daterange(b.start_date, b.end_date, '[)')
        && pg_catalog.daterange(p_from, p_to, '[)')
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

-- Today in the property's time zone (property.timezone, a required IANA name).
create function private.unit_local_today(p_unit_id uuid)
returns date
language sql
stable
security definer
set search_path = ''
as $$
  select (now() at time zone p.timezone)::date
  from public.property_unit pu
  join public.property p on p.tenant_id = pu.tenant_id and p.id = pu.property_id
  where pu.id = p_unit_id;
$$;

revoke all on function private.unit_local_today(uuid) from public, anon, authenticated;

-- Null, or the first error of a requested stay in this order: invalid_dates,
-- check_out_not_after_check_in, in_the_past, too_far_ahead (check-out more than 365 days ahead).
create function private.stay_error(p_unit_id uuid, p_check_in date, p_check_out date)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_check_in is null or p_check_out is null then 'invalid_dates'
    when p_check_out <= p_check_in then 'check_out_not_after_check_in'
    when p_check_in < private.unit_local_today(p_unit_id) then 'in_the_past'
    when p_check_out > private.unit_local_today(p_unit_id) + 365 then 'too_far_ahead'
  end;
$$;

revoke all on function private.stay_error(uuid, date, date) from public, anon, authenticated;

-- synced_at is the oldest last_success_at of the unit's feeds, null while any feed never succeeded
-- and null without feeds (feed_count = 0 tells the two apart).
create function private.unit_calendar_sync(p_unit_id uuid)
returns table (synced_at timestamptz, feed_count integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    case when count(*) = count(f.last_success_at) then min(f.last_success_at) end,
    count(*)::integer
  from public.ical_feed f
  where f.property_unit_id = p_unit_id;
$$;

revoke all on function private.unit_calendar_sync(uuid) from public, anon, authenticated;

-- 2. Member and agent functions ----------------------------------------------------------------

create function public.unit_busy_ranges(unit_id uuid, from_date date, to_date date)
returns table (start_date date, end_date date)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.assert_unit_calendar_access(unit_busy_ranges.unit_id);
  if unit_busy_ranges.from_date is null
    or unit_busy_ranges.to_date is null
    or unit_busy_ranges.to_date <= unit_busy_ranges.from_date
    or unit_busy_ranges.to_date - unit_busy_ranges.from_date > 366 then
    raise exception 'the window must be 1 to 366 days' using errcode = '22023';
  end if;
  return query
    select r.start_date, r.end_date
    from private.unit_busy_ranges_raw(
      unit_busy_ranges.unit_id, unit_busy_ranges.from_date, unit_busy_ranges.to_date
    ) r;
end;
$$;

comment on function public.unit_busy_ranges(uuid, date, date) is
  'The merged busy ranges [start_date, end_date) of a unit inside [from_date, to_date), clipped to it. Members of the unit''s tenant and the agent token of a conversation on the unit; 42501 for anyone else and for an unknown unit; 22023 for a window that is empty or longer than 366 days (issue #95, D7).';

revoke all on function public.unit_busy_ranges(uuid, date, date) from public, anon, authenticated;
grant execute on function public.unit_busy_ranges(uuid, date, date) to authenticated;

create function public.check_availability(unit_id uuid, check_in date, check_out date)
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
    from private.unit_busy_ranges_raw(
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
  'Whether a stay [check_in, check_out) is free: {available, overlapping [{start_date, end_date}] clipped to the stay, calendar_synced_at (oldest feed success, null while a feed never succeeded or without feeds), feed_count}, or {error}: invalid_dates, check_out_not_after_check_in, in_the_past, too_far_ahead (dates in the property''s time zone). Members of the unit''s tenant and the agent token of a conversation on the unit; 42501 for anyone else and for an unknown unit (issue #95, D5, D7).';

revoke all on function public.check_availability(uuid, date, date)
  from public, anon, authenticated;
grant execute on function public.check_availability(uuid, date, date) to authenticated;

-- M3.3 prices each night here (seasonal prices); the signature stays.
create function public.quote_stay(unit_id uuid, check_in date, check_out date, guests integer)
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
          'date', quote_stay.check_in + g.i,
          'price_cents', v_unit.nightly_price_cents
        )
        order by g.i
      ),
      count(*)::integer,
      sum(v_unit.nightly_price_cents::bigint)::bigint
    into v_nightly, v_nights, v_total
    from pg_catalog.generate_series(0, quote_stay.check_out - quote_stay.check_in - 1) as g (i);

  return pg_catalog.jsonb_build_object(
    'nights', v_nights,
    'nightly', v_nightly,
    'total_cents', v_total,
    'currency', v_unit.currency
  );
end;
$$;

comment on function public.quote_stay(uuid, date, date, integer) is
  'The price of a stay [check_in, check_out) in integer cents: {nights, nightly [{date, price_cents}], total_cents, currency}, or {error}: invalid_dates, check_out_not_after_check_in, in_the_past, too_far_ahead, then invalid_guests (below 1) and too_many_guests (above max_guests). A quote is not a booking. Members of the unit''s tenant and the agent token of a conversation on the unit; 42501 for anyone else and for an unknown unit (issue #95, D5).';

revoke all on function public.quote_stay(uuid, date, date, integer)
  from public, anon, authenticated;
grant execute on function public.quote_stay(uuid, date, date, integer) to authenticated;

-- 3. Public functions for the unit page --------------------------------------------------------

create function public.public_busy_days(unit_id uuid, from_date date, to_date date)
returns table (day date)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if public_busy_days.from_date is null
    or public_busy_days.to_date is null
    or public_busy_days.to_date <= public_busy_days.from_date
    or public_busy_days.to_date - public_busy_days.from_date > 186 then
    raise exception 'the window must be 1 to 186 days' using errcode = '22023';
  end if;
  return query
    select distinct r.start_date + g.i
    from private.unit_busy_ranges_raw(
      public_busy_days.unit_id, public_busy_days.from_date, public_busy_days.to_date
    ) r
    cross join lateral pg_catalog.generate_series(0, r.end_date - r.start_date - 1) as g (i)
    order by 1;
end;
$$;

comment on function public.public_busy_days(uuid, date, date) is
  'The busy days of a unit inside [from_date, to_date) for the public unit page: dates only, never an id, a source or a UID. Anyone may call it; no row for an unknown unit; 22023 for a window that is empty or longer than 186 days (issue #95, D7).';

revoke all on function public.public_busy_days(uuid, date, date) from public, anon, authenticated;
grant execute on function public.public_busy_days(uuid, date, date) to anon, authenticated;

create function public.public_calendar_synced_at(unit_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select s.synced_at from private.unit_calendar_sync(public_calendar_synced_at.unit_id) s;
$$;

comment on function public.public_calendar_synced_at(uuid) is
  'When the busy days of a unit were last confirmed: the oldest feed success, null while a feed never succeeded and null without feeds. One timestamp, nothing else. Anyone may call it (issue #95).';

revoke all on function public.public_calendar_synced_at(uuid) from public, anon, authenticated;
grant execute on function public.public_calendar_synced_at(uuid) to anon, authenticated;
