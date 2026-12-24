-- iCal sync fails closed (issue #117):
-- 1. sync_blocked_dates gains keep_uids: the rows of events the agent could not read are neither
--    deleted nor rewritten, the host sees a warning, and etag/content_hash are not stored so the
--    next sync re-parses instead of being skipped as unchanged.
-- 2. mark_ical_unchanged, record_ical_empty_hold and record_ical_fetch_failure take a required
--    expected_version and write nothing when sync_version moved since the run read the feed.
-- 3. A property timezone change also moves sync_version (an in-flight apply becomes stale) and
--    makes the feed due now.
-- 4. A unit check_in_time change resets the cache of its feeds the same way: the end of a
--    date-time booking is rounded against the unit's check-in time.

-- 1. sync_blocked_dates with keep_uids. The signature changes, so the old function is dropped.
drop function public.sync_blocked_dates(uuid, jsonb, text, text, bigint);

-- One transaction scoped to one feed: upsert by UID (updated_at moves only when the dates change),
-- delete the UIDs missing from this fetch, reset the feed's health. A bad range raises 23514 and
-- rolls back everything, never a partial apply. No row when the feed is gone. FOR UPDATE re-reads
-- the latest committed row, so a concurrent apply that committed first makes this one stale.
create function public.sync_blocked_dates(
  feed_id uuid,
  events jsonb,
  etag text,
  content_hash text,
  expected_version bigint,
  keep_uids text[] default '{}'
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
  v_keep text[] := coalesce(sync_blocked_dates.keep_uids, '{}');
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
  where not (e.value ->> 'uid' = any (v_keep))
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
      and b.ical_uid <> all (v_uids)
      and b.ical_uid <> all (v_keep);
  get diagnostics v_deleted = row_count;

  -- LANDMINE: with kept UIDs the etag and content hash are not stored, so the next fetch is
  -- re-parsed and re-applied; storing them would let mark_ical_unchanged clear the warning while
  -- the feed is still unreadable.
  update public.ical_feed f
    set etag = case when cardinality(v_keep) > 0 then null else sync_blocked_dates.etag end,
      content_hash = case
        when cardinality(v_keep) > 0 then null
        else sync_blocked_dates.content_hash
      end,
      sync_version = f.sync_version + 1,
      last_synced_at = now(),
      last_success_at = now(),
      last_error = case
        when cardinality(v_keep) > 0
          then 'Some events in this calendar could not be read; their previous dates are kept.'
        else null
      end,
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

comment on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[]) is
  'Applies one fetch of one feed in one transaction: events [{uid, start, end}] upserted by UID, UIDs missing from the fetch deleted, the feed''s health reset, sync_version + 1. Rows of keep_uids (events that could not be read) are neither deleted nor rewritten; then last_error carries a warning and etag/content_hash are stored as null. Returns status ''stale'' and writes nothing when sync_version differs from expected_version. Never touches another feed. No row when the feed is gone. Service role only (issues #94, #110, #117, D7).';

revoke all on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[])
  from public, anon, authenticated;
grant execute on function public.sync_blocked_dates(uuid, jsonb, text, text, bigint, text[])
  to service_role;

-- 2. The health writes, fenced by sync_version like the apply.
drop function public.mark_ical_unchanged(uuid);

create function public.mark_ical_unchanged(feed_id uuid, expected_version bigint)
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
    where f.id = mark_ical_unchanged.feed_id
      and f.sync_version = mark_ical_unchanged.expected_version;
$$;

comment on function public.mark_ical_unchanged(uuid, bigint) is
  'Records a successful fetch of unchanged content: clears the failure state and resets consecutive_empty (an unchanged fetch breaks a run of empty fetches), keeps blocked dates, etag and content_hash. Writes nothing when sync_version differs from expected_version. Service role only (issues #94, #110, #117, D7).';

revoke all on function public.mark_ical_unchanged(uuid, bigint) from public, anon, authenticated;
grant execute on function public.mark_ical_unchanged(uuid, bigint) to service_role;

drop function public.record_ical_empty_hold(uuid);

create function public.record_ical_empty_hold(feed_id uuid, expected_version bigint)
returns integer
language sql
volatile
security definer
set search_path = ''
as $$
  update public.ical_feed f
    set consecutive_empty = f.consecutive_empty + 1,
      last_error = 'The calendar came back empty; keeping the previous dates.',
      last_synced_at = now(),
      next_sync_at = now() + interval '15 minutes'
    where f.id = record_ical_empty_hold.feed_id
      and f.sync_version = record_ical_empty_hold.expected_version
    returning f.consecutive_empty;
$$;

comment on function public.record_ical_empty_hold(uuid, bigint) is
  'Holds back a suspicious empty fetch: blocked dates kept, consecutive_empty + 1 (returned), the host sees why in last_error. Null and nothing written when the feed is gone or sync_version differs from expected_version. Service role only (issues #94, #117, D7).';

revoke all on function public.record_ical_empty_hold(uuid, bigint)
  from public, anon, authenticated;
grant execute on function public.record_ical_empty_hold(uuid, bigint) to service_role;

drop function public.record_ical_fetch_failure(uuid, text, integer);

-- A failed fetch or parse: blocked dates untouched, back off, and once the feed has had no success
-- for 24 hours queue one owner email per feed and UTC day, in the same transaction (D6).
create function public.record_ical_fetch_failure(
  feed_id uuid,
  error text,
  retry_in_minutes integer,
  expected_version bigint
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_feed record;
  v_queued integer := 0;
begin
  update public.ical_feed f
    set consecutive_failures = f.consecutive_failures + 1,
      last_error = left(record_ical_fetch_failure.error, 500),
      last_synced_at = now(),
      next_sync_at = now() + pg_catalog.make_interval(
        mins => greatest(1, least(coalesce(record_ical_fetch_failure.retry_in_minutes, 15), 360))
      )
    where f.id = record_ical_fetch_failure.feed_id
      and f.sync_version = record_ical_fetch_failure.expected_version
    returning f.id, f.tenant_id, f.last_success_at, f.created_at
    into v_feed;
  if not found then
    return false;
  end if;

  if coalesce(v_feed.last_success_at, v_feed.created_at) <= now() - interval '24 hours' then
    insert into public.outbox (tenant_id, kind, payload, dedupe_key)
    values (
      v_feed.tenant_id,
      'host_ical_feed_failing',
      pg_catalog.jsonb_build_object('ical_feed_id', v_feed.id),
      'ical-failing-' || v_feed.id || '-'
        || pg_catalog.to_char(now() at time zone 'UTC', 'YYYY-MM-DD')
    )
    on conflict on constraint outbox_dedupe_key_key do nothing;
    get diagnostics v_queued = row_count;
  end if;

  return v_queued > 0;
end;
$$;

comment on function public.record_ical_fetch_failure(uuid, text, integer, bigint) is
  'Records a failed fetch or parse: consecutive_failures + 1, last_error (plain words, never the URL), next try in retry_in_minutes (1 to 360). Queues host_ical_feed_failing once per feed and UTC day after 24 hours without success; returns true when it did. Writes nothing and returns false when the feed is gone or sync_version differs from expected_version. Service role only (issues #94, #117, D7).';

revoke all on function public.record_ical_fetch_failure(uuid, text, integer, bigint)
  from public, anon, authenticated;
grant execute on function public.record_ical_fetch_failure(uuid, text, integer, bigint)
  to service_role;

-- 3. The parse of a feed depends on the property timezone, but the 304 and content hash skips
-- depend only on the remote bytes: a timezone change clears both so the next sync re-parses, and
-- moves the fencing token so a run that read the feed before the change cannot apply.
create or replace function private.reset_ical_feed_cache()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.ical_feed f
    set etag = null,
      content_hash = null,
      sync_version = f.sync_version + 1,
      next_sync_at = now()
    from public.property_unit pu
    where pu.tenant_id = new.tenant_id
      and pu.property_id = new.id
      and f.tenant_id = pu.tenant_id
      and f.property_unit_id = pu.id;
  return null;
end;
$$;

comment on function private.reset_ical_feed_cache() is
  'Trigger function: after a property''s timezone changes, clears etag and content_hash of every iCal feed of its units, moves sync_version (an in-flight apply becomes stale) and makes the feeds due now, so the next sync re-parses with the new timezone (issues #110, #117).';

-- 4. The same reset for one unit's feeds when its check_in_time changes.
create function private.reset_unit_ical_feed_cache()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.ical_feed f
    set etag = null,
      content_hash = null,
      sync_version = f.sync_version + 1,
      next_sync_at = now()
    where f.tenant_id = new.tenant_id
      and f.property_unit_id = new.id;
  return null;
end;
$$;

comment on function private.reset_unit_ical_feed_cache() is
  'Trigger function: after a unit''s check_in_time changes, clears etag and content_hash of its iCal feeds, moves sync_version and makes them due now, so the next sync re-parses with the new check-in time (issue #117).';

revoke all on function private.reset_unit_ical_feed_cache() from public;

create trigger property_unit_check_in_resets_ical_cache
  after update of check_in_time on public.property_unit
  for each row
  when (old.check_in_time is distinct from new.check_in_time)
  execute function private.reset_unit_ical_feed_cache();
