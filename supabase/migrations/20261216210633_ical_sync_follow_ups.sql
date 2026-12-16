-- iCal sync follow-ups (issue #110):
-- 1. ical_feed.sync_version, the fencing token of sync_blocked_dates.
-- 2. sync_blocked_dates gains expected_version: an apply based on an older read of the feed is
--    refused ('stale') and writes nothing.
-- 3. mark_ical_unchanged resets consecutive_empty: only empty fetches in a row count.
-- 4. A property timezone change clears the etag and content_hash of its units' feeds, so the next
--    sync re-parses the feed with the new timezone.

-- 1. Fencing token.
alter table public.ical_feed
  add column sync_version bigint not null default 0 check (sync_version >= 0);

comment on column public.ical_feed.sync_version is
  'The fencing token of sync_blocked_dates: incremented by every apply; an apply whose expected_version differs is refused as stale (issue #110).';

-- 2. sync_blocked_dates with the fence. The return type changes, so the old function is dropped.
drop function public.sync_blocked_dates(uuid, jsonb, text, text);

-- One transaction scoped to one feed: upsert by UID (updated_at moves only when the dates change),
-- delete the UIDs missing from this fetch, reset the feed's health. A bad range raises 23514 and
-- rolls back everything, never a partial apply. No row when the feed is gone. FOR UPDATE re-reads
-- the latest committed row, so a concurrent apply that committed first makes this one stale.
create function public.sync_blocked_dates(
  feed_id uuid,
  events jsonb,
  etag text,
  content_hash text,
  expected_version bigint
)
returns table (status text, upserted integer, deleted integer)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_feed record;
  v_uids text[];
  v_upserted integer;
  v_deleted integer;
begin
  select f.id, f.tenant_id, f.property_unit_id, f.sync_version
    into v_feed
    from public.ical_feed f
    where f.id = sync_blocked_dates.feed_id
    for update;
  if not found then
    return;
  end if;

  if v_feed.sync_version is distinct from sync_blocked_dates.expected_version then
    status := 'stale';
    upserted := 0;
    deleted := 0;
    return next;
    return;
  end if;

  if sync_blocked_dates.events is null
    or pg_catalog.jsonb_typeof(sync_blocked_dates.events) <> 'array' then
    raise exception 'events must be a JSON array' using errcode = '22023';
  end if;

  v_uids := array(
    select e.value ->> 'uid' from pg_catalog.jsonb_array_elements(sync_blocked_dates.events) e
  );

  insert into public.blocked_date (
    tenant_id, property_unit_id, ical_feed_id, ical_uid, start_date, end_date
  )
  select distinct on (e.value ->> 'uid')
    v_feed.tenant_id,
    v_feed.property_unit_id,
    v_feed.id,
    e.value ->> 'uid',
    (e.value ->> 'start')::date,
    (e.value ->> 'end')::date
  from pg_catalog.jsonb_array_elements(sync_blocked_dates.events) with ordinality as e (value, n)
  -- Duplicate UIDs in one fetch: the last one wins.
  order by e.value ->> 'uid', e.n desc
  on conflict on constraint blocked_date_ical_feed_id_ical_uid_key do update
    set start_date = excluded.start_date,
      end_date = excluded.end_date,
      updated_at = now()
    where (blocked_date.start_date, blocked_date.end_date)
      is distinct from (excluded.start_date, excluded.end_date);
  get diagnostics v_upserted = row_count;

  delete from public.blocked_date b
    where b.ical_feed_id = v_feed.id
      and b.ical_uid <> all (v_uids);
  get diagnostics v_deleted = row_count;

  update public.ical_feed f
    set etag = sync_blocked_dates.etag,
      content_hash = sync_blocked_dates.content_hash,
      sync_version = f.sync_version + 1,
      last_synced_at = now(),
      last_success_at = now(),
      last_error = null,
      consecutive_failures = 0,
      consecutive_empty = 0,
      next_sync_at = now() + interval '15 minutes'
    where f.id = v_feed.id;

  status := 'applied';
  upserted := v_upserted;
  deleted := v_deleted;
  return next;
end;
$$;

comment on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint) is
  'Applies one fetch of one feed in one transaction: events [{uid, start, end}] upserted by UID, UIDs missing from the fetch deleted, the feed''s health reset, sync_version + 1. Returns status ''stale'' and writes nothing when sync_version differs from expected_version. Never touches another feed. No row when the feed is gone. Service role only (issues #94, #110, D7).';

revoke all on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint)
  from public, anon, authenticated;
grant execute on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint)
  to service_role;

-- 3. 304 or the same content hash: a healthy feed, its blocked dates stay as they are.
create or replace function public.mark_ical_unchanged(feed_id uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  update public.ical_feed f
    set last_synced_at = now(),
      last_success_at = now(),
      last_error = null,
      consecutive_failures = 0,
      consecutive_empty = 0,
      next_sync_at = now() + interval '15 minutes'
    where f.id = mark_ical_unchanged.feed_id;
$$;

comment on function public.mark_ical_unchanged(uuid) is
  'Records a successful fetch of unchanged content: clears the failure state and resets consecutive_empty (an unchanged fetch breaks a run of empty fetches), keeps blocked dates, etag and content_hash. Service role only (issues #94, #110, D7).';

revoke all on function public.mark_ical_unchanged(uuid) from public, anon, authenticated;
grant execute on function public.mark_ical_unchanged(uuid) to service_role;

-- 4. The parse of a feed depends on the property timezone, but the 304 and content hash skips
-- depend only on the remote bytes: a timezone change clears both so the next sync re-parses.
create function private.reset_ical_feed_cache()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.ical_feed f
    set etag = null,
      content_hash = null
    from public.property_unit pu
    where pu.tenant_id = new.tenant_id
      and pu.property_id = new.id
      and f.tenant_id = pu.tenant_id
      and f.property_unit_id = pu.id;
  return null;
end;
$$;

comment on function private.reset_ical_feed_cache() is
  'Trigger function: clears etag and content_hash of every iCal feed of the property''s units after its timezone changes, so the next sync re-parses with the new timezone (issue #110).';

revoke all on function private.reset_ical_feed_cache() from public;

create trigger property_timezone_resets_ical_cache
  after update of timezone on public.property
  for each row
  when (old.timezone is distinct from new.timezone)
  execute function private.reset_ical_feed_cache();
