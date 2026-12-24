-- Issue #213: public.ical_export gets record_fetch.
--
-- Since #210 a unit may import a sibling unit's export, so our own sync agent (User-Agent
-- host-issebya-ical-sync) fetches that export every 15 minutes. Such a fetch must not stamp
-- property_unit.ical_export_last_fetched_at, the echo rule's evidence
-- (private.blocked_date_is_echo): only a fetch by another platform shows that our export was read.
-- The route decides from the User-Agent and passes record_fetch. A one-argument call keeps the
-- default true and still stamps. private.blocked_date_is_echo and sync_blocked_dates are unchanged.

drop function public.ical_export(text);

-- One row for a known token (bookings is [] when there is nothing to export), no row for an
-- unknown or null token, so the route can tell 404 from an empty calendar. Never reads
-- blocked_date (no re-export of imported dates, D7) and never returns guest, price or status.
create function public.ical_export(token text, record_fetch boolean default true)
returns table (unit_name text, bookings jsonb)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if ical_export.token is null then
    return;
  end if;

  if ical_export.record_fetch then
    update public.property_unit pu
      set ical_export_last_fetched_at = now()
      where pu.ical_export_token = ical_export.token;
  end if;

  return query
    select pu.name,
      coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.jsonb_build_object(
            'booking_id', k.id,
            'start_date', k.start_date,
            'end_date', k.end_date,
            'updated_at', k.updated_at
          )
          order by k.start_date, k.id
        ) filter (where k.id is not null),
        '[]'::jsonb
      )
    from public.property_unit pu
    left join public.booking k
      on k.property_unit_id = pu.id
      and k.status in ('hold', 'confirmed')
      and (k.status = 'confirmed' or k.hold_expires_at > now())
      and k.end_date >= private.unit_local_today(pu.id) - 30
    where pu.ical_export_token = ical_export.token
    group by pu.id, pu.name;
end;
$$;

comment on function public.ical_export(text, boolean) is
  'The export calendar of the unit whose ical_export_token is token (a bearer secret of 192 random bits): unit_name and bookings [{booking_id, start_date, end_date, updated_at}] of the confirmed bookings and live holds (hold_expires_at in the future) that ended at most 30 days ago in the property''s time zone, in start order. Never imported blocked dates (D7, no loops), never guest, price or status. No row for an unknown or null token. A known token stamps property_unit.ical_export_last_fetched_at (the echo rule''s evidence) without moving updated_at, unless record_fetch is false (the route passes false for our own sync agent''s fetches, issue #213); a null record_fetch does not stamp. The token itself is never stored or logged. anon and authenticated (issues #160, #210, #213, D7).';

revoke all on function public.ical_export(text, boolean) from public, anon, authenticated;
grant execute on function public.ical_export(text, boolean) to anon, authenticated;
